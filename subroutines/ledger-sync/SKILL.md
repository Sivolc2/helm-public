---
name: ledger-sync
description: Subroutine. After a step changes files, bring the project ledger up to date - what was implemented, what was raised but not done, what is blocked or changed course.
type: subroutine
when: after-changes
---

# Ledger sync

Do not edit project files in this subroutine.

1. Run `helmctl ledger` to see what is already recorded.
2. From the work done in this session so far, record only what is missing:
   - a capability that now works: `helmctl feature implemented "<title>" --def "<one line: what it does and where to see it>"`
   - an idea or direction raised but not carried out: `helmctl feature potential "<title>" --def "<one line>"`
   - something blocking progress: `helmctl note blocker "<text>"`
   - a change of plan: `helmctl note pivot "<what changed and why>"`
3. Reuse an existing title rather than adding a near-duplicate.
4. End with exactly one line: `VERDICT: pass — ledger updated (<n> entries)`.
