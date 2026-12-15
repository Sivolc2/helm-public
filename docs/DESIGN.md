# Helm design throughline

Source: the two **Endless Space 2** screens (main menu and options), with one borrowed accent from the **Halo Wars "The Signal"** loading screen.

**Throughline in one sentence:** a quiet slate-teal field drawn in thin cyan line — rings, arcs and nodes sitting on orbits — with light, wide-tracked uppercase labels, and a single warm amber reserved for "this needs you".

Rules that follow from it:

- **Field.** Background is a slate-to-teal gradient (`#0c171e → #1b313c`), never flat black. Panels are a hairline border on slightly lighter glass; no boxes inside boxes.
- **Line language.** Circles, arcs and 1px strokes. Things that are alive sit on a ring; a session is a node on its project's orbit. Corners are square or fully round, nothing in between.
- **Type.** Labels: light weight, uppercase, tracked wide (Avenir Next / system). Machine facts (paths, branches, costs, tool names): monospace. Body text is sentence case and quiet.
- **Colour means state, never decoration.** Cyan = alive/working and structure. Amber = needs you (the Halo signal node). Coral = failed. Pale green = finished cleanly. Violet (`#b7a3ff`, drawn as a square, not a circle) = ready for your review. Grey-blue = dormant. No other accents.
- **Motion means activity.** Only running things move (a slow orbit pulse). Nothing animates for flourish.
- **Game layer carries information.** The project's centrepiece is the plan: a box-and-arrow process DAG. Boxes are the one place rectangles lead: each is a step with a state stripe in the state colours, dashed while the plan is a draft, arrows turning green once the earlier step is built. The HUD bar shows real resources (spend, running, waiting, rate-limit window). The profile shows counts derived from actual work and the user's own journal — no invented points, no streaks.

Considered and left out (deliberately, to avoid averaging): Dune's sand palette, Into the Breach's pixel chrome, Skyrim's serif menus, the Kurzgesagt saturated purples.
