# Test visits (ground truth)

Reonic's photos and transcripts are not linked, so each visit pairs one official transcript with the official
photos that match it, plus a few generated photos (`fixtures/generated/`, prompt saved next to each image).
Photos from different houses are a known limitation: they test sorting and cross-checking, not visual consistency.

- `reonic:<file>` resolves against `REONIC_DATA_DIR` (Reonic data, never committed); `gen:<file>` against `fixtures/generated/`.
- `expected.items[itemId]`: acceptable `status` values and, when filled, acceptable `options` (Radio/Checkbox text) or `contains` (Freetext keywords).
- `expected.slots[partId]`: photos that must be in the slot (`must`), may be (`may`), must not be (`mustNot`), and the slot status.
- `expected.flags`: hazard types the planner flags must include. `expected.mustNotFlag`: false alarms.
- `planted`: what each visit is designed to test, in plain words.
