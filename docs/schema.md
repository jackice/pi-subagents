# Public schemas

## `task` tool

```text
action: list | run | status | wait | cancel | steer | resume | follow_up
goal?: string              # required for run
mode?: foreground | background   # required for run; optional for resume/follow_up
runId?: string             # status/wait/cancel/steer/resume/follow_up
attemptId?: string         # exact-attempt selection for status/wait/cancel/steer/resume/follow_up
message?: string           # steer
tasks?: Array<{ agent: string; task: string; name?: string }>  # run: 1..4 items
workspaceRef?: { workspaceId: string; generation: number }     # optional run target
```

- `tools` frontmatter is mandatory for an agent.
- `run` foreground returns the terminal snapshot; background returns queued/running snapshots. Foreground wait cancellation persists a cancel command for each exact attempt and waits for settlement; a pre-aborted call performs no admission.
- `resume`/`follow_up` inherit the source attempt's effective tools/access/schema/workspace/input roots (narrowing only), keep `runId`, and create a new `attemptId`. Reused virtual result handles cannot be followed up.
- Mutating tasks require an independent worktree or managed `workspaceRef` (background and multi-item batches included). An active owner blocks mutating native Task dispatch without a controller token.
- Result-envelope success requires normal turn completion (`stopReason=stop`), non-empty output, and schema match; `aborted`/`length`/`error`/`toolUse` never settle as success.

## Event bus facade

Request:

```text
jackice:subagents:v2:request
{ v: 2, callId, method, params, epoch?, ownerRef?, controllerToken? }
```

Reply:

```text
jackice:subagents:v2:reply:<callId>
{ v: 2, callId, epoch, ok, result? | error? }
```

Methods:

```text
hello, listAgents, spawn, spawnMany, delegate, getByOperation, list, inspect,
wait, cancel, steer, reuse, resume, followUp, reattach, confirmCleanup,
owner.open, owner.acquire, owner.release, owner.close,
workspace.open, workspace.inspect, workspace.claim, workspace.releaseClaim,
workspace.recoverClaim, workspace.close
```

- Mutating methods require the current session epoch and, when an owner is active, its `controllerToken`; workspace operations and queued runs are bound to the owner and admitted controller generation.
- `owner.open`/`owner.acquire` persist per-operation identity (operationId, nonce, admitted generation, outcome). Only the exact current active generation may recover a lost ACK; historical/released/superseded operations never reacquire and same operationId with a different nonce conflicts (`OWNER_OPERATION_CONFLICT`). Legacy owner records without operation history fail closed with `OWNER_MIGRATION_REQUIRED`; existing tasks stay readable and a new owner/epoch is required.
- Workspace mutations and admission commits revalidate owner state/token/generation inside the same runtime lock as the state transition. Ownerless admission is allowed only when the authoritative owner is absent and the route is explicitly ownerless; if an owner becomes active before commit, missing/mismatched tokens fail closed. A trusted local Task read-only route may admit while an active owner exists, but mutation remains token-gated.
- `spawn` accepts `worktree: true`. `delegate` accepts `{ operationId (UUID), goal, mode, workspace?, tasks: [{ agent, task, name?, access: read|write, outputSchema?, inputs?, expectedAgentDigest? }] }`; request digests bind workspace id+generation, access, schema, and inputs.
- `workspace.open(operationId, baseOid)` is idempotent per owner+operation; `closed` is terminal, and replaying `open` for a `ready` record whose root is missing/unregistered fails with `WORKSPACE_OPEN_FAILED` (recover via `workspace.close` replay). `workspace.claim`/`releaseClaim` replay by operation id without reacquiring released permissions. `workspace.recoverClaim` requires owner, exact bound attempt, terminal state, and confirmed cleanup. `workspace.close` accepts `disposition: retain | remove_clean`; `remove_clean` refuses dirty trees, active claims, or delivered commits (`WORKSPACE_DIRTY`/`WORKSPACE_CLAIMED`).
- `hello.capabilities` advertises `exactAttempt`, `durableReceipt`, `genericSchema`, `ownerFence`, `readOnlyArtifactInput`, `managedWorkspace`, `managedArtifactInput`.

## Agent frontmatter

```text
name|id, description, tools, skills?, optionalSkills?, model?, thinking?,
systemPromptMode?, extensions?, allowedModels?, context?,
inheritProjectContext?, inheritGlobalContext?, inheritSkills?
```

`tools` is required. Unknown frontmatter keys are rejected.

## Review report

```json
{
  "verdict": "pass|fail|blocked",
  "summary": "string (1..4000)",
  "findings": [
    { "severity": "critical|high|medium|low", "message": "string", "file": "string?", "line": 0 }
  ]
}
```

## SDD node

```text
nodeId, deliveryId, role, schemaSha256, correlation,
runId, attemptId, state, structuredOutput?, verdict?, recordedAt
```

 Nodes append to `.pi/sdd/<deliveryId>/runtime-nodes.jsonl`.

## Execution evidence

- Attempt results are strict envelopes: `{ version: 1, runId, attemptId, nonce, output?, structured?, error?, sessionPath?, usage?, cleanup?, modelInfo? }`; success envelopes require non-empty output and schema-valid `structured` matching `output`.
- Terminal attempt snapshots are immutable. Only verified cleanup evidence may upgrade monotonically (including a valid manifest-nonce result proving cleanup for an already terminal/unknown attempt); once cleanup is `confirmed`, higher-revision stale messages cannot downgrade it; late result content and late tool events never rewrite formal terminal output/state. Terminal outcomes settle the same attempt against newer non-terminal progress/cancel revisions only through authoritative rebase; ordinary snapshot commits carry `expectedRevision` and compare the disk revision under lock (stale restore inference that cannot match the read revision is rejected without writing disk/cache/receipts), while trusted terminal reductions preserve authoritative reservation/workspace/owner references. Pending terminal proposals keep their locked state and monotonically merge later `confirmed` cleanup evidence; rejected persistence never publishes settled/onSettled before a durable commit. Transient I/O failures retry with bounded backoff and later recover on a slow retry without re-executing the backend or force-releasing uncertain resources, otherwise returning `PERSISTENCE_PENDING` with diagnostics; otherwise report explicit `PERSISTENCE_PENDING`. Accepted cancel (`cancelling`) settles a successful/no-error result as `cancelled` without adopting output; a genuine provider error settles as `failed` and is adopted consistently across live, control, reattach, and restart recovery. RunStore commits are transactional: all writers re-read authoritative disk state under lock, return committed/current/conflict receipts, and service/facade publish only the returned authoritative snapshot. Restored and live terminal resource reconciliation retries transient capacity/claim/lease failures independently (per-resource diagnostics are only cleared by that resource's success), and repeated restores are idempotent. Subsequent `wait` calls read the current monotonic terminal snapshot so upgraded cleanup evidence is visible.
- A pending `workspace.releaseClaim` intent blocks claim replay/token rotation until the release operation converges; cancelled/terminal resource cleanup is monotonic and idempotent.
- Backend results report cleanup `confirmed` only after verified disposal/exit; unproven cleanup keeps the capacity slot `unknown` until confirmed.
- `resume`/`follow_up` re-verify staged input digests before dispatch; modified staged bytes fail with `INPUT_TAMPERED`, and legacy input paths without a digest manifest fail closed before dispatch.
- Reuse requires a matching workspace content fingerprint (tracked diff plus untracked files excluding `node_modules/` and `.git/`) and a schema-valid source result.
