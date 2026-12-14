# Wards scope: a fixed cliché list, and no voice-drift claim

Date: 2026-12-14
Issue: #139

## Decision

Option B ships for clichés. Option A ships for voice drift.

- Wards stay the writer's own banned words and phrases. A ward can warn or block.
- Cliché detection is a separate, fixed list of common phrases in
  `CLICHE_PHRASES` (`src-tauri/src/llm.rs`). The scan ignores case and folds
  whitespace, so a phrase broken across a line still matches.
- A cliché hit is a warning. It never blocks an answer and never mixes with the
  writer's ward hits.
- Voice drift is not measured. The README, `PRODUCT.md` and the Wards panel no
  longer claim it.

## Why

A fixed word list is deterministic, testable and honest about what ran. Voice
drift needs a baseline, a measure, a threshold and a false-positive policy. That
is a product design job, not a small code change.

## What the UI says

The Wards panel says the cliché check is a fixed phrase list, not an AI style
check, and that voice drift is not measured. The Co-Writer shows cliché hits in
a separate line under the ward warnings.
