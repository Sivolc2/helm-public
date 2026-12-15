# Helm

A command surface for agent work: every session in its own git worktree, visible on one systems map, promptable from any device on your tailnet. "Helm" is a working name.

This is a static snapshot of a private project, published for reference. It is not kept in sync.

## Run

- **Mac app:** `~/Applications/Helm.app` (rebuild with `./mac/build.sh`). It starts the server if none is running and leaves it running on quit; "Quit and Stop Server" (⇧⌘Q) ends both.
- **Server only:** `node server/helm.mjs` → http://127.0.0.1:8941. No npm dependencies (Node ≥ 22).
- **Phone / other devices:** open the address shown under Devices (tailnet only), then enter a six-digit code created on the Mac.

## How it is organised

- **Left:** projects, each with its worktree sessions nested under it (sessions an agent started sit under their parent; the project's steward is marked ◆).
- **Project view:** the mission (your words), the plan (see below), the ledger (built / in development / potential, threads, blockers, pivots), and per-project switches for step tagging and subroutines.
- **Session view:** Convo, Steps (one card per step: request, file changes, tags), Swarm (child sessions and subagents), Changes (diff against base), Used (mission, knowledge read, packs, skills, subroutines).
- **Composer:** free-type at the bottom of every project and session. Chips choose the target (new worktree, manager agent, in place), model, permissions, feature, packs and an optional spend cap. Choices are remembered.

## The steward and human items

Each project has one **steward**: the agent you talk to about that project, docked beside the board. It runs the work through worktree sessions it starts itself, keeps the plan and ledger, and gathers what needs you into **Human items**. You can still open any session and talk to it directly.

Human items is one list of everything the project is waiting on you for. Helm fills part of it from live state (a plan awaiting agreement, permission requests with Allow / Deny, sessions ready for review, failures). Agents add the rest with `helmctl human "<ask>"`. Answering an item sends your answer to the steward, who passes it on. When a session fails, gets stuck or has changes to review, Helm sends the steward a short digest so it can steer or escalate (one steward turn each; switch off under Project setup).

The steward can be switched off per project (the "Turn off" button on its panel); the chat box then starts sessions directly and no digests are sent.

## Cleanup and deprecation

**Clean up** on a project asks its steward to tidy: archive finished or abandoned sessions (`helmctl archive`), deprecate obsolete or duplicate features and plan steps with a reason (`helmctl feature deprecated "<title>" --why "…"`), resolve stale blockers, drop dead threads. All of that is reversible; deprecated items sit in a collapsed list with Restore. Anything irreversible (deleting worktrees or branches) the steward lists under Human items instead of doing.

## Skill scout

Once a week (Monday morning, switch in Settings) or on "Run now" on the Skills page, an agent reads a digest of the last seven days of sessions (what you asked, permission prompts you answered, failures) and drafts up to three skills that would have made the week faster, each with the evidence it was drawn from. Drafts live in `data/skill-proposals/` and appear on the Skills page; **Install globally** copies one into `~/.claude/skills`. Nothing is installed without that click.

## Reports, Markdown and file preview

Every session is told to end each turn with the same three-part report: **Key summary**, **What changed**, **What I need from you**. Helm shows it as a card, and whatever is in the third part becomes that session's entry under Human items (kept current each turn, cleared when it says "Nothing"). Answering the item sends your answer to the session that asked.

Replies and Markdown files render with headings, nested and task lists, tables, quotes, links, fenced code with colouring and a copy button, `diff` blocks in red and green, `==highlight==`, and callouts (`> [!note]`, `[!warning]`, `[!done]`, `[!question]`, `[!danger]`).

Any file path in a reply (in backticks or a Markdown link), in a step's file list, on a tool row or in a knowledge folder opens in a preview pane on the right: Markdown rendered or as source, code with line numbers, images shown. It reads files under your home folder or temp folders only, never dot-files or dot-folders.

## The plan

Each project's centrepiece is a plan: a process DAG of steps, each with what it is, what done looks like, and which steps it needs first. The steward drafts it (`helmctl plan start`, `helmctl plan step`), you read it as boxes and arrows, edit any step, and press **Agree to this plan**. Until then no plan step can start; after that a step starts in its own worktree once the steps it needs are built. If an agent changes an agreed plan it drops back to draft for you. The same plan is written to `PLAN.md` in the project's knowledge folder, which every session reads. Work outside the plan is still possible from the composer.

## For agents: `helmctl`

Every session gets `bin/helmctl` on its PATH and `HELM_API`, `HELM_SESSION`, `HELM_PROJECT` in its environment. `helmctl help` lists it: `spawn`, `status`, `say`, `read`, `ledger`, `feature`, `note`, `tag`. Single `helmctl` commands run without a permission prompt. Agent-started sessions are capped (8 running at once by default, two levels deep).

## Permissions

Sessions run with Claude Code's `--permission-prompt-tool` pointed at `server/permit-mcp.mjs`. New sessions default to Claude Code's `auto` permission mode (safe actions such as reads, web fetches and ordinary commands run; risky ones ask); the default is under Settings and each session's mode can be changed from its composer. A tool call that needs approval pauses the session, shows as "needs you" on every device, and continues on Allow once / Always allow here / Deny.

## Subroutines

A subroutine is a skill whose frontmatter has `type: subroutine`. Switch it on per project; Helm then runs it as its own step after any step that changes files, before the worktree is marked ready for review, and reads a final `VERDICT: pass|fail — …` line. Shipped in `subroutines/`: `adversarial-validation` (uses the `codex` skill when present) and `ledger-sync`. Subroutines in `~/.claude/skills` or a project's `.claude/skills` are picked up too.

## Step tagging (Jev)

Per project: off, Jev, or a local Ollama model. Each step is classified as feature / thread / blocker / pivot. Tags at 0.6+ are shown on the step; at 0.8+ a thread, blocker or pivot is filed in the ledger, marked as suggested by the tagger. Jev runs through a separate classifier script (not included; set its path in Settings) and sends the step's request and reply text to TypeSafe's cloud API, so it is off by default.

## Helm as its own project

Helm's own repository can be registered in Helm as a meta project. Sessions on it work in worktrees under `data/worktrees/helm/`, so the running app (served from the main checkout) is not changed until a branch is merged. Project skills live in `.claude/skills/` (e.g. `jev-tag`).

## Layout

- `server/helm.mjs` — HTTP + SSE server; harness adapters (Claude Code, Ollama chat, opencode); worktrees; ledger; tagging; subroutines; import; profile. `server/permit-mcp.mjs` — the permission tool. `bin/helmctl` — the agent CLI. `subroutines/` — shipped subroutine skills.
- `web/` — the UI (vanilla JS). `docs/DESIGN.md` — the design throughline.
- `mac/` — WKWebView shell and build script.
- `data/` — state, per-session event logs, worktrees, access token (not for sharing).

## Access model

Listens on loopback and the Tailscale address only. Loopback is trusted; other devices need the pairing cookie. Host allowlist and same-origin check on writes. A paired device has full control (it can run agents), so pair only your own. Traffic inside the tailnet is plain HTTP over WireGuard. Do not put this behind a reverse proxy as-is: proxied requests would look local.

## Environment

`HELM_PORT`, `HELM_DATA`, `HELM_NO_TAILNET=1`, `HELM_BIND=<extra address>`, `HELM_HOSTNAMES=<extra allowed hostnames>`.

## Licence

MIT. See `LICENSE`.
