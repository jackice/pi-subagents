# Public schemas

## `subagent` tool

```text
action: list | run | status | wait | cancel | steer | resume | follow_up | parallel
agent?: string
task?: string
mode?: foreground | background
runId?: string
message?: string
tasks?: Array<{ agent: string; task: string; name?: string; nodeId?: string }>
workspaceRef?: { workspaceId: string; generation: number }
```

- `tools` frontmatter is mandatory for an agent.
- Foreground runs return the terminal snapshot; background runs return the queued/running snapshot.
- `parallel` rejects agents containing `edit`, `write`, or `bash`.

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
hello, listAgents, spawn, spawnMany, list, inspect, wait, cancel, steer,
reuse, resume, followUp, reattach, confirmCleanup, owner.open, owner.acquire,
owner.release, owner.close, workspace.open, workspace.close
```

Owner checks apply to run-targeted methods. `spawn` accepts `worktree: true`.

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
