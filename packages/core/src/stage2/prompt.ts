import { describeAnswerItem, type AnswerItem } from "../reonic/checklist.js";
import { renderSegments, type Segment } from "../reonic/transcript.js";

/** Bump when the prompt or schema changes: it is part of the cache key. */
export const STAGE2_PROMPT_VERSION = "s2-v2";

export function stage2Prompt(opts: { meetingName?: string; segments: Segment[]; items: AnswerItem[] }): string {
  return `You are assisting a German solar / battery / heat-pump installer. Below is the transcript of an on-site visit
between a consultant and the homeowner(s)${opts.meetingName ? ` ("${opts.meetingName}")` : ""}. Speakers are anonymised.

## Task
1. speakers: decide each speaker's role (consultant asks the survey questions, measures, takes photos; homeowner answers about their house).
2. claims: extract every fact a planner needs. Skip small talk, sales talk and pricing banter.
   - One claim per fact. text = the fact in one plain sentence, in English.
   - segmentIds = the segment(s) that state it (include the question segment if the answer only makes sense with it).
   - quote = a short exact excerpt copied verbatim from those segments (no paraphrase, no ellipsis inside).
   - kind: "observation" when the consultant checks it on site (measures, looks, reads a nameplate);
     "statement" for a plain fact; "wish" for what the customer wants; "uncertain" when hedged ("I think", "maybe");
     "correction" when it replaces something said earlier.
   - relatedItemIds: the checklist items this claim helps answer (may be empty).
   - suggestedOption: if a related item has options, the exact option text this claim supports; else "".
   - confidence: how sure the claim is true given who said it and how.
   - Decisions: when someone chooses between options or turns something down, state the outcome explicitly, including what was
     rejected ("chose X, no separate Y"). Also cite the segments that explain the options, so the claim can be understood alone.
     If explained constraints leave only one option, name that option and say why.
   Keep contradictions: if two people (or the same person later) say different things, extract both claims.
3. photoIntents: every moment the consultant takes or retakes a photo ("let me take a picture of …"), with its subject.
4. summary: 3-5 sentences a planner can read in 10 seconds.

## Checklist items (answer targets)
${opts.items.map(describeAnswerItem).join("\n")}

## Transcript
${renderSegments(opts.segments)}`;
}
