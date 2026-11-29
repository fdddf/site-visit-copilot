import { basename } from "node:path";
import { generateJson } from "../llm/gemini.js";
import type { AnswerItem } from "../reonic/checklist.js";
import { indexSegments, normalizeForMatch, type Transcript } from "../reonic/transcript.js";
import { JsonCache, sha256 } from "../util.js";
import { STAGE2_PROMPT_VERSION, stage2Prompt } from "./prompt.js";
import { CUSTOMER_ROLES, MIN_ROLE_CONFIDENCE, Stage2ModelOutput, stage2ResponseSchema, type Claim, type Stage2Result } from "./schema.js";

/** The model says where the customer agreed. Code checks that the customer really is the one speaking there. */
export function isCustomerConfirmed(c: { position: string; customerRole?: string; ownerRole?: string; singleSpeaker: boolean }): boolean {
  if (c.position === "confirmed") return CUSTOMER_ROLES.includes(c.customerRole ?? "");
  return c.position === "reported" && c.singleSpeaker && c.ownerRole === "consultant";
}

/** Extract grounded claims from one transcript. `sourceId` prefixes segment and claim ids (e.g. "t1"). */
export async function runStage2(opts: {
  sourceId: string;
  file: string;
  transcript: Transcript;
  items: AnswerItem[];
  model: string;
  thinkingLevel?: string;
  cacheDir?: string;
  useCache?: boolean;
}): Promise<Stage2Result> {
  const cache = new JsonCache(opts.cacheDir ?? ".cache/stage2");
  const segments = indexSegments(opts.transcript, `${opts.sourceId}_seg`);
  const bySeg = new Map(segments.map((s) => [s.segmentId, s]));
  const itemIds = new Set(opts.items.map((i) => i.itemId));
  const prompt = stage2Prompt({ meetingName: opts.transcript.meetingName, segments, items: opts.items });
  const modelTag = `${opts.model}${opts.thinkingLevel ? `@${opts.thinkingLevel}` : ""}`;
  const key = `${sha256(prompt).slice(0, 24)}-${modelTag.replace(/[^\w.@-]/g, "_")}-${STAGE2_PROMPT_VERSION}`;
  const base = { sourceId: opts.sourceId, file: basename(opts.file) };

  const hit = opts.useCache === false ? undefined : await cache.get<Stage2Result>(key);
  if (hit?.status === "ok") return { ...hit, ...base, meta: { ...hit.meta, cached: true } };

  try {
    const res = await generateJson({
      model: opts.model,
      thinkingLevel: opts.thinkingLevel,
      schema: stage2ResponseSchema(segments.map((s) => s.segmentId), [...itemIds]),
      parts: [{ text: prompt }],
    });
    const out = Stage2ModelOutput.parse(res.json);
    // A role the model isn't sure about must not turn anyone into the customer.
    const roleOf = new Map(out.speakers.map((s) => [s.speaker, s.confidence >= MIN_ROLE_CONFIDENCE ? s.role : ("other" as const)]));
    const singleSpeaker = new Set(segments.map((s) => s.speaker)).size === 1;

    // Grounding gate: keep only claims whose cited segments exist and contain the quote.
    let dropped = 0;
    const claims: Claim[] = [];
    for (const [i, c] of out.claims.entries()) {
      const segs = c.segmentIds.map((id) => bySeg.get(id)).filter((s) => s !== undefined);
      if (segs.length === 0) {
        dropped++;
        continue;
      }
      const haystack = normalizeForMatch(segs.map((s) => s.text).join(" "));
      const quote = normalizeForMatch(c.quote);
      const grounded = quote.length > 0 && haystack.includes(quote);
      // The segment that carries the quote names the speaker; fall back to the last cited one (usually the answer).
      const owner = segs.find((s) => normalizeForMatch(s.text).includes(quote)) ?? segs[segs.length - 1]!;
      claims.push({
        ...c,
        relatedItemIds: c.relatedItemIds.filter((id) => itemIds.has(id)),
        claimId: `${opts.sourceId}_c${String(i + 1).padStart(3, "0")}`,
        sourceId: opts.sourceId,
        speaker: owner.speaker,
        speakerRole: roleOf.get(owner.speaker),
        timeSeconds: segs[0]!.timeSeconds,
        customerConfirmed: isCustomerConfirmed({
          position: c.customerPosition,
          customerRole: roleOf.get(bySeg.get(c.customerSegmentId)?.speaker ?? ""),
          ownerRole: roleOf.get(owner.speaker),
          singleSpeaker,
        }),
        grounded,
        ...(grounded ? {} : { confidence: Math.min(c.confidence, 0.3) }),
      });
    }

    const result: Stage2Result = {
      ...base,
      status: "ok",
      speakers: out.speakers,
      claims,
      photoIntents: out.photoIntents.map((p) => ({ ...p, timeSeconds: bySeg.get(p.segmentId)?.timeSeconds })),
      summary: out.summary,
      meta: { model: modelTag, promptVersion: STAGE2_PROMPT_VERSION, latencyMs: res.latencyMs, cached: false, inputTokens: res.inputTokens, outputTokens: res.outputTokens, droppedClaims: dropped },
    };
    await cache.set(key, result);
    return result;
  } catch (err) {
    return {
      ...base,
      status: "stage_error",
      speakers: [],
      claims: [],
      photoIntents: [],
      summary: "",
      error: err instanceof Error ? err.message : String(err),
      meta: { model: modelTag, promptVersion: STAGE2_PROMPT_VERSION, latencyMs: 0, cached: false, droppedClaims: 0 },
    };
  }
}
