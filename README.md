# Site Visit Copilot

Turns the photos and conversation from a home visit into a filled installer checklist, with the evidence for every
answer and flags for what is missing, contradictory or easy to overlook. Built for the Reonic track at Big Berlin Hack 2026.

**The model proposes, code decides.** Gemini reads photos and conversations. Tested code decides what gets filled in,
and nothing is filled without evidence.

## Run it

Needs Node 24+ and pnpm 9.

```bash
pnpm install
cp .env.example .env      # add GEMINI_API_KEY; set STAGE1_MODEL=gemini-4-hydrogen and STAGE1_THINKING=LOW
pnpm start                # builds the web app, then serves http://localhost:8787
```

The Reonic dataset is not part of this repository. Unpack it and point `REONIC_DATA_DIR` at it to get the three demo
visits and the default checklist. Without it, choose **New visit** and upload photos, a transcript and a checklist
(for example `fixtures/checklists/conditional.json`).

Gradium, ClickHouse and Tavily are optional. Without a key, their features are switched off and the rest still works.

| Command | What it does |
| --- | --- |
| `pnpm start` | Build and run the app |
| `pnpm run api` + `pnpm dev` | Server and web app with hot reload |
| `pnpm visit v1` | Run one demo visit in the terminal (`--checklist <file>` for another checklist) |
| `pnpm eval` | Score the pipeline against the test visits |
| `pnpm test`, `pnpm typecheck` | Unit tests and types |
| `pnpm models` | List the Gemini models your key can use |

The app listens on this machine only. To use it on a phone, set `APP_PASSWORD` (user name `planner`) and put an HTTPS
tunnel in front. Without a password, requests from other hosts or through a proxy are refused.

## How it works

1. **Photos** (`stage1`): one photo per call, so a finding can't end up on the wrong photo. Returns category, quality,
   matching checklist slots, unmet slot requirements, observations and hazards, all from fixed vocabularies.
2. **Conversation** (`stage2`): speaker roles and claims from transcripts and voice notes. Code checks that each quote
   really appears in the cited segments. Also finds photos the consultant said they took.
3. **Reconciliation** (`stage3`)
   - Items that conditions depend on are answered first. Code then works out which parts of the checklist are visible.
   - For each item the model gives one reading from photos and one from the conversation, with evidence ids.
     `policy.ts` drops invalid evidence and decides the status. Each result names the rule that decided it.
   - A separate **verifier** sees only the question, the answer, photo findings and original quotes. It can withdraw a
     Radio or Checkbox answer, but never change one.
   - Code assigns photos to slots. Photos that are unusable or miss a written requirement are shown as retakes.
   - A review pass looks for contradictions and overlooked issues outside the checklist. Findings without evidence are dropped.

| Situation | Result |
| --- | --- |
| Clear photo against a statement | `conflict`, photo suggested |
| Consultant's on-site check against a photo | `conflict`, on-site check suggested |
| Unclear photo against a statement | `needs_human` |
| Wishes, plans, ownership | Conversation counts; a difference is a `conflict` |
| Nothing seen or said | `missing`, never guessed |
| Failed model call | `stage_error`, never shown as "missing" |
| Planner's answer | Locked. Evidence added later that disagrees raises an alert |

Signatures and display-only items are never sent to the model as questions. Results are cached by content, so repeated
runs make no model calls. Adding a photo analyses that photo and then runs reconciliation again (about 30 seconds).

## Testing

`pnpm eval` runs three visits from `fixtures/visits`. Reonic's photos and transcripts are not linked, so each visit
combines one transcript with matching photos, and two photos are generated (prompts are saved next to them).

| Check | Result |
| --- | --- |
| Answers | 50 of 53 |
| Photo slots | 31 of 31 |
| Expected flags raised | 8 of 8 |
| False alarms avoided | 4 of 4 |
| **Wrong fills** (wrong value, or a value without justification) | **1** |

**Read these numbers with care.** The same three visits were used to improve the pipeline, so this is a regression
test, not an estimate of accuracy on new visits. Some expected photo slots were corrected during development after
re-reading the slot instructions. Not every checklist item has an expected answer.

### Known limitations

- A mid-terrace house is filled in as "Single-family house" (the wrong fill above; we want to check it with an installer).
- One ownership hint is missed, and one "Apply for a meter?" answer is left to the planner instead of being filled in.
- Model confidence does not separate right from wrong answers, including the wrong fill. The rules and verifier do that work.
- Free-text answers need evidence but are not checked by the verifier, and don't raise an alert after being locked.
- "Photo quality check" items are not yet calculated from the photo results and can be unreliable.
- A photo that can't answer a question can occasionally cause a false conflict.
- Photos in a test visit come from different houses, which can cause extra contradiction flags.

## Privacy and security

- Visits stay in a local SQLite database and upload folder (`.data/`, not in git). Photos and transcripts are sent to
  Gemini for analysis. Voice recordings, and the text of the spoken photo check, are sent to Gradium (EU endpoint by default).
- The browser re-encodes photos added in the app, which removes EXIF data such as the GPS position.
- ClickHouse receives statuses, rules, timings, token counts and item ids, never answers, quotes or photos.
- Tavily receives only fixed, generic search terms, never visit data.
- The spoken check before leaving names missing photos only, never hazards or costs, because the customer may be listening.
- API keys stay on the server. Uploads are checked by content and size and stored under random names. Changes need a
  custom request header (CSRF protection), and the app sets a strict Content Security Policy.

## Partner technology

| Partner | Used for | Status |
| --- | --- | --- |
| **Google DeepMind** | Gemini 4 Hydrogen for all three stages; Gemini image model for two test photos | Live |
| **Gradium** | Voice notes become evidence (speech-to-text); spoken photo check (text-to-speech) | Built, not yet run against the live API |
| **ClickHouse** | Traces, answer revisions and evaluation history, shown under "Test results" | Built, not yet run against a live database |
| **Tavily** | Looks up public rules for flags such as asbestos or old meter cabinets | Built, not yet run against the live API |

Also used: TypeScript, Hono, Zod, Node's built-in SQLite, React, Vite and Tailwind CSS.

`packages/core` holds the pipeline, `apps/server` the API, `apps/web` the workbench and `apps/cli` the command-line tools.
`packages/core/src/reonic/checklist.types.ts` is Reonic's checklist format, provided for this hackathon.
