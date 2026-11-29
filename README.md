# Site Visit Copilot

**Get it right on the first visit.** An iPhone app guides field workers through a home visit and checks every photo on
site. AI compares photos, conversations and documents and fills the installer's checklist, with evidence for every
answer. The planner reviews it and asks the worker or the customer for what is missing. Approved visits go to the
business software. Built for the Reonic track at
Big Berlin Hack 2026.

It is not another project management tool. It is the quality check between the house and the planning desk.

```
Plan visit → guided capture → photo check on site → "before you leave" check → submit
           → AI comparison → planner review → ask the worker or customer → approve → webhook or export
```

![Workflow: plan, capture, check before leaving, compare, decide and approve. If something is missing, the worker or customer adds it.](video/diagrams/workflow.svg)

**The model proposes, code decides.** Gemini reads photos and conversations. Tested code decides what gets filled in,
and nothing is filled without evidence.

**A sales proposal is never recorded as the customer's wish.** "I'll put a wallbox in" from the consultant is not a yes
from the customer. The model points to the sentence in which the customer agrees, and code checks that the customer is
the one speaking there. Otherwise the planner sees "proposed, not confirmed by the customer".

## The product

| Part | What it does |
| --- | --- |
| **Field app** (`apps/ios`, SwiftUI) | Today's visits, a guided photo list, instant blur and exposure hints, spoken instructions for each photo, AI feedback on each photo (also spoken), voice notes, documents, tasks from the office, and a check before leaving. It can record the conversation while photos are taken, after everyone has agreed, with **live text and a live translation**. Wrong photos can be undone or deleted, and recordings can be played with their text. Photos and recordings are saved first and uploaded in the background. Finishing a visit works offline too. |
| **Planner workspace** (`apps/web`, React) | A board of all visits, review in checklist order with large photos and original quotes, risks first, one-click conflict decisions, one place to add any material, approval, export, team, phones and connections. Recordings play next to their transcript with each speaker's role: click a sentence to hear it. Click a quote to hear it or open its document. Updates live. |
| **Customer page** (`/customer`) | A customer can add missing photos or answers on their own phone, without an account: a link, plus a code sent by text message. They only see the points they were asked about. |
| **Connections** | REST API, signed webhooks and an MCP server for AI assistants. |
| **Server** (`apps/server`, Hono + Postgres) | Companies, roles and phone pairing, a visit workflow with an audit trail, repeat-safe checksummed uploads, and a durable job queue with leases and retries. |
| **Pipeline** (`packages/core`) | Photo, conversation and reconciliation stages, with the rules that decide every answer. |

How it stays reliable:
- A visit can't be submitted until the server has **every file the phone captured**, and every follow-up task has new evidence or a reason.
- If a worker process dies, its job is picked up again. The old process can't save a late result.
- If something changes during an analysis, the outdated result is dropped and the visit is analysed again.
- Webhooks are saved together with the approval and retried, so an approval can't get lost on the way. They can arrive twice.
- Failed calls and failed transcriptions are shown as failures, **never as missing evidence**.

## Any material, no special formats

Under **Materials**, planners drop in what they already have: photos, bills, quotes, PDFs, recordings, or the text of an
email. The server detects the type from the content. Gemini tells photos of the house from photos of documents, copies
the relevant text from documents, and writes down recordings with a speaker and a time for each turn. Everything becomes
the same kind of numbered segment, so quotes, speaker rules and double-checks work the same way. Transcripts in Reonic's
JSON format can still be imported.

## Live text and translation

While recording, the phone shows what is being said and translates it into English, German, French, Spanish or
Portuguese. It connects directly to Gradium with two streams: speech-to-text with automatic language detection, and the
`stt-translate` model. The server only hands out links with a token that works once and expires within seconds, so the API key never
reaches the phone. In a test with a German recording, the first words appeared after about 1.6 seconds. Translations
arrive sentence by sentence, so they take longer.

The translation model waits for complete sentences, and people often stop halfway. Without help, half a sentence was held
back and mixed with the next one. The app now listens for pauses in the first stream and ends the sentence in the second
one. If words keep coming but no translation arrives, it ends the sentence after 10 seconds and reconnects after 20.

The live text is a preview. It isn't saved or used as evidence, and recording continues without it. The final text is
made from the recording: by Gemini for conversations, because it tells speakers apart, and by Gradium for voice notes.

## Connect other software

Admins create connections under **Settings**. Each one has its own token with limited permissions, belongs to one company
and can be disconnected at any time. **No connection can approve a visit or send anything to a worker or customer.**

**REST** (`Authorization: Bearer svc_…`)

| Request | What it does |
| --- | --- |
| `POST /api/v1/visits` | Creates a visit. Repeating it with the same `externalId` returns the first visit. |
| `GET /api/v1/visits?externalId=…`, `GET /api/v1/visits/:id` | Status, open points, conflicts and risks |
| `GET /api/v1/visits/:id/export`, `GET /api/v1/visits/:id/photos/:photoId` | The approved checklist with its evidence |

**Webhook:** `visit.approved` contains the whole export. It is signed as described by
[Standard Webhooks](https://www.standardwebhooks.com). Use `webhook-id` to ignore repeats.

**MCP** (`/mcp`, Streamable HTTP, official TypeScript SDK): `list_visits`, `get_visit` and `get_answers` let an assistant
answer "Which visits can't be planned yet, and why?" with evidence. `draft_follow_up` writes a suggestion that a planner
has to review and send. It uses bearer tokens, which is enough for a demo but doesn't implement MCP's OAuth 2.1
authorization yet.

These are our own interfaces. **They are not connected to Reonic's API.** They use Reonic's checklist format and ids, so a
connector could be built once we have access to it.

## Run it

Needs Node 24+ and pnpm 9.

```bash
pnpm install
cp .env.example .env      # add GEMINI_API_KEY; GRADIUM_API_KEY for voice, VONAGE_* for text messages
pnpm start                # http://localhost:8787
```

The first start creates a login in `.data/first-login.txt`. The database is Postgres embedded in the app, so there is
nothing else to install. Set `DATABASE_URL` to use a Postgres server.

The Reonic dataset is not part of this repository. Unpack it and point `REONIC_DATA_DIR` at it to get the
default checklist, and set `SEED_DEMO=1` to also get demo visits. Without the dataset, upload a checklist when planning a visit, for example
`fixtures/checklists/conditional.json`.

Gradium, Vonage, ClickHouse and Tavily are optional. Without a key, their features are switched off.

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
| `pnpm eval --visits h1,h2` | Score the held-out conversations |
| `pnpm listen --visit h1` | Test telling speakers apart on generated speech (needs ffmpeg) |
| `pnpm visit v1` | Run one test visit in the terminal (`--checklist <file>` for another checklist) |
| `pnpm models` | List the Gemini models your key can use |

## How it works

![Architecture: the apps and other software use one server on Google Cloud. Its evidence pipeline and partner services are Gemini, Gradium, Vonage, ClickHouse and Tavily.](video/diagrams/architecture.svg)

1. **Photos** (`stage1`): one photo per call, so a finding can't end up on the wrong photo. Returns category, quality,
   matching checklist slots, unmet slot requirements, observations and hazards, all from fixed vocabularies.
2. **Conversations and documents** (`intake`, `stage2`): recordings and documents become segments, then speaker roles and
   claims. Code checks that each quote really appears in the cited segments. Each claim also says whether it is about
   this customer or somebody else (a brother's offer), and whether the customer agreed. Also finds photos the consultant
   said they took.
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
| What the customer wants, when, and their budget | Only counts in the customer's own words or with their clear agreement, otherwise `needs_human`. Their own later correction counts. A consultant's voice note may report a decision |
| Somebody else's house, offer or plan | Never used for this customer |
| Statements that differ | Only settled by a correction, an on-site check or a document; otherwise `conflict` |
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
| Answers | 51 of 53 |
| Photo slots | 31 of 31 |
| Expected flags raised | 8 of 8 |
| False alarms avoided | 4 of 4 |
| **Wrong fills** (wrong value, or a value without justification) | **1** |

**Read these numbers with care.** The same three visits were used to improve the pipeline, so this is a regression
test, not an estimate of accuracy on new visits. Some expected photo slots were corrected during development after
re-reading the slot instructions. Not every checklist item has an expected answer.

**Held-out conversations:** `fixtures/heldout` has two conversations we wrote to test the speaker rules. In one, the customer
never accepts the proposals. In the other, they clearly do. The conversations and expected answers were committed before
the model first saw them (`f571bf5`). The **first run passed 13 of 13 checks, with no wrong fills**. We then adjusted the rules
because of the three visits above. A new run again passed 13 of 13, but that one is no longer a blind test. Two short,
written conversations don't show how well it works in general.

**Telling speakers apart:** we turned both conversations into speech with three Gradium voices. Gemini found all three
speakers and assigned **38 of 38 turns** correctly. These voices are clean and never talk over each other, so real homes
will be harder. We haven't measured it on real recordings.

### Known limitations

- A mid-terrace house is filled in as "Single-family house" (the wrong fill above; we want to check it with an installer).
- One "Apply for a meter?" answer is left to the planner instead of being filled in.
- The text of a document comes from Gemini. Its quotes are only checked against that text, so check important numbers in
  the original, which is one click away.
- If iOS closes the app during a conversation recording, that recording is lost. Recordings are limited to 45 minutes.
- The live translation has only been tested with clean, generated speech. We translated with a target language set on the
  speech-to-text connection. Gradium's guides describe translation only for speech-to-speech, so this may change.
- Our Gradium plan allows three live connections at once, and one recording uses two.
- Deleting a file also removes its text, the current results and the cached model results of that visit. Database
  backups keep their copy until they expire.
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
- Login and pairing limits are kept in memory, so the cloud setup runs a single instance. Limits for text messages are in the database.
- Webhook signing secrets are stored in the database in clear text, because they are needed to sign each message.
- The phone checks for news while the app is open. There are no push notifications yet.

## Privacy and security

- Planners sign in with a password (scrypt, N=2^17), optionally followed by a Vonage code, and an HttpOnly, SameSite=Strict session cookie. Changes also need a custom
  header (CSRF protection). Login and pairing attempts are limited.
- Two-step sign-in is turned on and off with the password and a code. Six one-time recovery codes help if no message
  arrives. If Vonage is down, sign-in stays locked except for recovery codes. Codes allow three attempts, and the number
  of messages per phone is limited.
- A customer link shows nothing personal before the code is confirmed. Its secret is in the part after `#`, which
  browsers don't send to the server. It works for 7 days and stops working when the visit is approved. Customers never
  see results and are told not to open meter cabinets, climb on roofs or touch wiring.
- **Recordings need everyone's agreement.** The app shows what to say first, and the server rejects a conversation without
  a recorded confirmation. A recording can be deleted again. The server then refuses to take that file back, and phones
  delete their copy the next time they sync. We designed this with § 201 of the German Criminal Code in
  mind, but it isn't legal advice: get legal review before real use.
- Documents, emails and conversations are treated as data. Assistants can read them through MCP, but can only create drafts.
- Webhooks only go to public HTTPS addresses. The address is checked again when connecting, and redirects aren't followed.
- Phones connect with a code that works once, for 10 minutes. The server stores only hashes of codes and tokens. A lost
  phone can be disconnected. The token stays in that phone's Keychain, and the app only accepts HTTPS (except
  `localhost` in the simulator).
- Every request is limited to the user's company, including the ClickHouse statistics under "Quality". Field workers only see visits assigned to them.
- Files on the phone are encrypted until its first unlock after a restart and are excluded from backups. A phone that
  still has unsent files can't be connected to another server.
- The apps re-encode photos before upload, which removes EXIF data such as the GPS position. Uploads are checked by
  content, size and SHA-256, and stored under generated names.
- Photos, conversation recordings, documents and transcripts are sent to Gemini. Voice notes, live audio for
  text and translation, and the text that is read aloud go to Gradium (EU endpoint by default). Vonage receives the phone number that a code is sent to.
- ClickHouse receives statuses, rules, timings, token counts and technical ids, never answers, quotes or photos. Tavily
  receives only fixed, generic search terms.
- Spoken texts use photo instructions, photo feedback and open points, not detected risks or costs, because the customer may be listening. They are off while a
  conversation is recorded, so they can't end up in it.
- API keys stay on the server (Secret Manager in the cloud). A strict Content Security Policy is set, without inline scripts or
  styles. Uploads, analyses and API calls are limited per user or token.

## Partner technology

| Partner | Used for | Status |
| --- | --- | --- |
| **Google DeepMind** | Gemini 4 Hydrogen for all three stages, for recordings with several speakers and for documents; Gemini image model for two test photos | Live |
| **Gradium** | Spoken instructions for every photo, spoken feedback and the check before leaving (text-to-speech); live text and translation while recording (streaming); voice notes become evidence (speech-to-text) | Live |
| **Vonage** | Verify v2: two-step sign-in for planners, and text-message codes for customers | Live: two-step sign-in was turned on with a real text message. The customer page uses the same service, but so far it has only been tested with a simulated one |
| **ClickHouse** | Traces, answer revisions and evaluation history, shown under "Quality" | Live |
| **Tavily** | Looks up public rules for flags such as asbestos or old meter cabinets | Live |

Also used: TypeScript, Hono, Zod, PostgreSQL/PGlite, React, Vite, Tailwind CSS, Lucide, Swift and SwiftUI. It runs
on Google Cloud (Cloud Run, Cloud SQL, Cloud Storage, Secret Manager).

`packages/core/src/reonic/checklist.types.ts` is Reonic's checklist format, provided for this hackathon.
