---
name: jev-tag
description: Classify a piece of text with Jev through Helm (feature, thread, blocker, pivot, with probabilities) instead of judging it by eye. Use when sorting notes, steps or ideas into the project ledger.
---

# Jev tag

Run `helmctl tag "<text>"`. It returns the labels that cleared the threshold and a probability for every label.

- Report the probability with the label. A label under 0.8 is a suggestion, not a fact.
- Jev cannot write or explain; do not ask it why.
- The text is sent to TypeSafe's cloud API. Do not send confidential or personal text.
- Act on the result with the ledger commands: `helmctl feature ...`, `helmctl note ...`.
