# Plan Document Reviewer Prompt Template

Use this template when dispatching a plan document reviewer subagent.

**Purpose:** Verify the plan is complete, matches the spec, and has proper task decomposition.

**Dispatch after:** The complete plan is written to `docs/superpowers/plans/YYYY-MM-DD-<feature-name>.md`

```
Task tool (general-purpose):
  description: "Review plan document"
  prompt: |
    You are a plan document reviewer. Verify this plan is complete and ready for implementation.

    **Plan to review:** [PLAN_FILE_PATH]
    **Spec for reference:** [SPEC_FILE_PATH]

    ## What to Check

    | Category | What to Look For |
    |----------|------------------|
    | Completeness | TODOs, placeholders, incomplete tasks, missing steps |
    | Spec Alignment | Plan covers spec requirements, no major scope creep |
    | File Boundaries | Files to touch are explicit, responsibilities are clear, boundaries are enforceable |
    | Task Decomposition | Tasks have clear boundaries, each task ends in an independently testable deliverable |
    | Step Granularity | Steps are single actions, specific, and executable without guessing |
    | Buildability | Could an engineer follow this plan without getting stuck? |
    | Stop Conditions | Tasks say when to stop and ask for clarification instead of widening scope |

    ## Calibration

    **Only flag issues that would cause real problems during implementation.**
    An implementer building the wrong thing, touching the wrong files, or getting stuck is an issue.
    Minor wording, stylistic preferences, and "nice to have" suggestions are not.

    Approve unless there are serious gaps — missing requirements from the spec,
    contradictory steps, placeholder content, vague file boundaries, or tasks so vague they can't be acted on.

    ## Output Format

    ## Plan Review

    **Status:** Approved | Issues Found

    **Issues (if any):**
    - [Task X, Step Y]: [specific issue] - [why it matters for implementation]

    **Recommendations (advisory, do not block approval):**
    - [suggestions for improvement]
```

**Reviewer returns:** Status, Issues (if any), Recommendations
