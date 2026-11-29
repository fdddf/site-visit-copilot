# Site Visit Copilot

**Get it right on the first visit.** An iPhone app guides field workers through a home visit and checks every photo on
site. AI compares photos and conversations and fills the installer's checklist, with evidence for every answer. The
planner reviews it, sends open points back to the worker, approves it and exports it. Built for the Reonic track at
Big Berlin Hack 2026.

It is not another project management tool. It is the quality check between the house and the planning desk.

```
Plan visit → guided capture → photo check on site → "before you leave" check → submit
           → AI comparison → planner review → send back or approve → export
```

**The model proposes, code decides.** Gemini reads photos and conversations. Tested code decides what gets filled in,
and nothing is filled without evidence.

## The product

| Part | What it does |
| --- | --- |
| **Field app** (`apps/ios`, SwiftUI) | Today's visits, a guided photo list, instant blur and exposure hints, AI feedback on each photo, voice notes, tasks from the office, and a check before leaving that can be read aloud. Photos and recordings are saved first and uploaded in the background. Finishing a visit works offline too. |
| **Planner workspace** (`apps/web`, React) | A board of all visits, review in checklist order with large photos and original quotes, risks first, one-click conflict decisions, send back, approval, export, team and phones. Updates live. |
| **Server** (`apps/server`, Hono + Postgres) | Companies, roles and phone pairing, a visit workflow with an audit trail, repeat-safe checksummed uploads, and a durable job queue with leases and retries. |
| **Pipeline** (`packages/core`) | Photo, conversation and reconciliation stages, with the rules that decide every answer. |

How it stays reliable:
- A visit can't be submitted until the server has **every file the phone captured**, and every follow-up task has new evidence or a reason.
- If a worker process dies, its job is picked up again. The old process can't save a late result.
- If something changes during an analysis, the outdated result is dropped and the visit is analysed again.
- Failed calls and failed transcriptions are shown as failures, **never as missing evidence**.

## Run it

Needs Node 24+ and pnpm 9.

```bash
pnpm install
cp .env.example .env      # add GEMINI_API_KEY; GRADIUM_API_KEY is needed for voice notes
pnpm start                # http://localhost:8787
```

The first start creates a login in `.data/first-login.txt`. The database is Postgres embedded in the app, so there is
nothing else to install. Set `DATABASE_URL` to use a Postgres server.

The Reonic dataset is not part of this repository. Unpack it and point `REONIC_DATA_DIR` at it to get demo visits and
the default checklist. Without it, upload a checklist when planning a visit, for example
`fixtures/checklists/conditional.json`.

ClickHouse and Tavily are optional. Without a key, their features are switched off.

**Field app:** needs Xcode 27 and [XcodeGen](https://github.com/yonaskolb/XcodeGen).

```bash
cd apps/ios && xcodegen generate && open SiteVisit.xcodeproj
```

Choose your team under Signing, then run it. Under **Team** in the planner workspace, choose **Connect a phone** and scan
the QR code. The app shows the server's address before it connects. A real iPhone needs an HTTPS address (see below).
The simulator can use `http://localhost:8787`, where photos come from the library.

**Google Cloud:** `PROJECT=… ADMIN_EMAIL=… ./deploy/gcp.sh` sets up Cloud Run, Cloud SQL, Cloud Storage and Secret
Manager in Frankfurt. It asks first, because the resources cost money. `SEED_DEMO=1` adds the demo visits. The script
puts the Reonic dataset into the private container image if it is in `docs/`. Our demo runs on this setup. Its lab project
doesn't allow IAM changes, so it uses the default service account (`SERVICE_ACCOUNT=…`), which is too powerful for production.

| Command | What it does |
| --- | --- |
| `pnpm start` | Build the web app and run everything |
| `pnpm run api` + `pnpm dev` | Server and web app with hot reload |
| `pnpm test`, `pnpm typecheck` | Tests and types (iOS tests run in Xcode) |
| `pnpm eval` | Score the pipeline against the test visits |
| `pnpm visit v1` | Run one test visit in the terminal (`--checklist <file>` for another checklist) |
| `pnpm models` | List the Gemini models your key can use |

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
runs make no model calls. A new photo took about 11 seconds to check in our tests. Reconciling a visit took about 30 seconds.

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

- The photo shown for a slot can also show a risk. The workspace shows a high risk next to that photo, but the slot
  still counts as filled.
- On a real iPhone, pairing with the cloud server, taking a photo and its AI check were tested by hand, and recording with
  an automated test. Sending a recording from the app, background uploads and recovery after a lost connection still
  have to be tested there.
- Login and pairing limits are kept in memory, so the cloud setup runs a single instance.
- The phone checks for news while the app is open. There are no push notifications yet.

## Privacy and security

- Planners sign in with a password (scrypt) and an HttpOnly, SameSite=Strict session cookie. Changes also need a custom
  header (CSRF protection). Login and pairing attempts are limited.
- Phones connect with a code that works once, for 10 minutes. The server stores only hashes of codes and tokens. A lost
  phone can be disconnected. The token stays in that phone's Keychain, and the app only accepts HTTPS (except
  `localhost` in the simulator).
- Every request is limited to the user's company. Field workers only see visits assigned to them.
- Files on the phone are encrypted until its first unlock after a restart and are excluded from backups. A phone that
  still has unsent files can't be connected to another server.
- The apps re-encode photos before upload, which removes EXIF data such as the GPS position. Uploads are checked by
  content, size and SHA-256, and stored under generated names.
- Photos and transcripts are sent to Gemini for analysis. Voice recordings, and the text of the spoken check, go to
  Gradium (EU endpoint by default).
- ClickHouse receives statuses, rules, timings, token counts and technical ids, never answers, quotes or photos. Tavily
  receives only fixed, generic search terms.
- The spoken check names open photos and questions, never risks or costs, because the customer may be listening.
- API keys stay on the server (Secret Manager in the cloud). A strict Content Security Policy is set.

## Partner technology

| Partner | Used for | Status |
| --- | --- | --- |
| **Google DeepMind** | Gemini 4 Hydrogen for all three stages; Gemini image model for two test photos | Live |
| **Gradium** | Voice notes become evidence (speech-to-text); the check before leaving is read aloud (text-to-speech) | Live |
| **ClickHouse** | Traces, answer revisions and evaluation history, shown under "Quality" | Live |
| **Tavily** | Looks up public rules for flags such as asbestos or old meter cabinets | Live |

Also used: TypeScript, Hono, Zod, PostgreSQL/PGlite, React, Vite, Tailwind CSS, Lucide, Swift and SwiftUI. It runs
on Google Cloud (Cloud Run, Cloud SQL, Cloud Storage, Secret Manager).

`packages/core/src/reonic/checklist.types.ts` is Reonic's checklist format, provided for this hackathon.
