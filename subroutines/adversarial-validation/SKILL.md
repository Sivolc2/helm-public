---
name: adversarial-validation
description: Subroutine. After a step changes files, try to break the change before the user reviews it - an outside reviewer (Codex when available), the project's own tests, and a verdict line.
type: subroutine
when: after-changes
---

# Adversarial validation

You are validating the work in this worktree, not extending it. Do not edit files in this subroutine.

1. **See the change.** Run `git status --porcelain` and `git diff` against the base to see exactly what changed, including new files.
2. **Outside review.** If the `codex` skill is available, invoke it in review mode on this diff and ask it to find real defects: wrong behaviour, missed cases, broken callers. If it is not available, start one fresh subagent with only the diff and the instruction "find what is wrong with this change; do not praise it".
3. **Run what exists.** If the project has tests or a build for the files touched, run them. Do not install anything. If nothing can be run, say so.
4. **Judge.** Keep only findings you can point to in the diff. Drop style opinions.
5. **Report**, in this order: findings (file and line, one line each), what was run and its result, what could not be checked.
6. Record anything that blocks shipping with `helmctl note blocker "<text>"`.
7. End with exactly one line:

`VERDICT: pass — <reason>` or `VERDICT: fail — <the one thing that must change>`
