import { generateJson } from "../llm/gemini.js";
import { answerItems, imageSlots, type AnswerItem, type Checklist } from "../reonic/checklist.js";
import type { Stage1Result } from "../stage1/schema.js";
import type { Stage2Result } from "../stage2/schema.js";
import { JsonCache, sha256 } from "../util.js";
import { gatekeeperIds, visibleItems } from "./conditions.js";
import { renderSegments, type Segment } from "../reonic/transcript.js";
import { applyVerdict, assignSlots, claimEvidence, decideItem, hazardFlags, isUsable, photoEvidence, type EvidenceIndex } from "./policy.js";
import { itemsPrompt, reviewPrompt, STAGE3_PROMPT_VERSION, verifyPrompt, type Intent } from "./prompt.js";
import {
  ItemsOutput,
  itemsResponseSchema,
  ReviewOutput,
  reviewResponseSchema,
  VerifyOutput,
  verifyResponseSchema,
  type AnswerValue,
  type Flag,
  type ItemResult,
  type ModelItem,
  type SlotResult,
} from "./schema.js";

export type Stage3Call = { name: string; ok: boolean; cached: boolean; latencyMs: number; inputTokens?: number; outputTokens?: number; error?: string };

export type Stage3Result = {
  items: ItemResult[];
  slots: SlotResult[];
  flags: Flag[];
  calls: Stage3Call[];
  meta: { model: string; promptVersion: string; latencyMs: number };
};

/** Answers a planner set by hand. null = deliberately left empty. */
export type HumanLocks = Map<string, AnswerValue | null>;

export async function runStage3(opts: {
  checklist: Checklist;
  photos: Stage1Result[];
  conversation: Stage2Result;
  /** Full transcript: lets the verifier read what was said around a quote. */
  segments: Segment[];
  locks?: HumanLocks;
  model: string;
  thinkingLevel?: string;
  cacheDir?: string;
  useCache?: boolean;
}): Promise<Stage3Result> {
  const t0 = performance.now();
  const { checklist, photos, conversation } = opts;
  const locks: HumanLocks = opts.locks ?? new Map();
  const cache = new JsonCache(opts.cacheDir ?? ".cache/stage3");
  const modelTag = `${opts.model}${opts.thinkingLevel ? `@${opts.thinkingLevel}` : ""}`;
  const calls: Stage3Call[] = [];

  const items = answerItems(checklist);
  const slots = imageSlots(checklist);
  const claims = conversation.claims.filter((c) => c.grounded);
  const idx: EvidenceIndex = { photos: new Map(photos.map((p) => [p.photoId, p])), claims: new Map(claims.map((c) => [c.claimId, c])) };
  const photoIds = photos.filter((p) => p.status === "ok").map((p) => p.photoId);
  const claimIds = claims.map((c) => c.claimId);

  /** One cached model call. A failure is recorded and returned as undefined, so the rest of the checklist still fills. */
  async function call<T>(name: string, prompt: string, schema: Record<string, unknown>, parse: (json: unknown) => T): Promise<T | undefined> {
    const key = sha256(JSON.stringify([STAGE3_PROMPT_VERSION, modelTag, prompt, schema]));
    const hit = opts.useCache === false ? undefined : await cache.get<unknown>(key);
    try {
      if (hit !== undefined) {
        const parsed = parse(hit);
        calls.push({ name, ok: true, cached: true, latencyMs: 0 });
        return parsed;
      }
      const res = await generateJson({ model: opts.model, thinkingLevel: opts.thinkingLevel, schema, parts: [{ text: prompt }] });
      const parsed = parse(res.json);
      await cache.set(key, res.json);
      calls.push({ name, ok: true, cached: false, latencyMs: res.latencyMs, inputTokens: res.inputTokens, outputTokens: res.outputTokens });
      return parsed;
    } catch (err) {
      calls.push({ name, ok: false, cached: false, latencyMs: 0, error: err instanceof Error ? err.message : String(err) });
      return undefined;
    }
  }

  const incomplete = conversation.status === "stage_error" || photos.some((p) => p.status === "stage_error");

  function finalize(item: AnswerItem, ai: ItemResult): ItemResult {
    // If an earlier stage failed, "no evidence" may just be evidence we never extracted.
    const result: ItemResult =
      ai.status === "missing" && incomplete
        ? { ...ai, status: "stage_error", rule: "upstream_error", note: "Part of the evidence could not be analysed. Retry before treating this as missing." }
        : ai;
    if (!locks.has(item.itemId)) return result;

    // Human decisions are never overwritten. New evidence that disagrees is shown next to them instead.
    const value = locks.get(item.itemId) ?? null;
    const differs =
      item.type !== "Freetext" &&
      result.value !== null &&
      (value === null || [...value.partIds].sort().join() !== [...result.value.partIds].sort().join());
    return {
      ...result,
      status: value ? "filled" : "missing",
      value,
      confidence: 1,
      rule: "human_lock",
      lockedByHuman: true,
      ...(differs ? { revalidationAlert: `The evidence suggests a different answer (${result.rule}). Please check.` } : {}),
    };
  }

  async function answer(name: string, batch: AnswerItem[], isRetry = false): Promise<ItemResult[]> {
    if (batch.length === 0) return [];
    const schema = itemsResponseSchema({
      itemIds: batch.map((i) => i.itemId),
      partIds: batch.flatMap((i) => i.options.map((o) => o.partId)),
      photoIds,
      claimIds,
    });
    const out = await call(name, itemsPrompt(batch, photos, claims), schema, (j) => ItemsOutput.parse(j));
    const byId = new Map(out?.items.map((m) => [m.itemId, m]));
    // Models sometimes skip items in long lists. Ask once more, only for the skipped ones.
    const skipped = out && !isRetry ? batch.filter((i) => !byId.has(i.itemId)) : [];
    const [retried, verified] = await Promise.all([
      answer(`${name}_retry`, skipped, true),
      verify(name, batch.filter((i) => !skipped.includes(i)), byId),
    ]);
    const done = new Map([...retried, ...verified].map((r) => [r.itemId, r]));
    return batch.map((item) => done.get(item.itemId)!);
  }

  /** Independent check of every filled choice: does the cited evidence really answer this question? */
  async function verify(name: string, batch: AnswerItem[], byId: Map<string, ModelItem>): Promise<ItemResult[]> {
    const decided = batch.map((item) => ({ item, result: decideItem(item, byId.get(item.itemId), idx) }));
    const toCheck = decided.filter((d) => d.item.type !== "Freetext" && d.result.status === "filled");
    let verdicts = new Map<string, { supported: boolean; reason: string }>();
    if (toCheck.length) {
      const answers = toCheck.map(({ item, result }) => {
        const cited = result.evidence;
        const citedClaims = claims.filter((c) => cited.some((e) => e.type === "transcript" && e.claimId === c.claimId));
        const near = new Set(
          opts.segments.filter((s) => citedClaims.some((c) => c.segmentIds.includes(s.segmentId))).flatMap((s) => [-2, -1, 0, 1, 2].map((d) => s.index + d)),
        );
        return {
          item,
          answer: item.options.filter((o) => result.value!.partIds.includes(o.partId)).map((o) => o.text).join(" + "),
          photos: photos.filter((p) => cited.some((e) => e.type === "photo" && e.photoId === p.photoId)),
          claims: citedClaims,
          excerpts: renderSegments(opts.segments.filter((s) => near.has(s.index))),
        };
      });
      const out = await call(`${name}_verify`, verifyPrompt(answers), verifyResponseSchema(toCheck.map((d) => d.item.itemId)), (j) => VerifyOutput.parse(j));
      verdicts = new Map(out?.checks.map((c) => [c.itemId, c]));
    }
    return decided.map(({ item, result }) => finalize(item, item.type === "Freetext" ? result : applyVerdict(result, verdicts.get(item.itemId))));
  }

  // Intents get an id so the model can link them to slots without inventing any.
  const intents: Intent[] = conversation.photoIntents.map((p, i) => ({ intentId: `intent_${String(i + 1).padStart(2, "0")}`, subject: p.subject }));
  const reviewPromise = call(
    "review",
    reviewPrompt(slots, intents, photos, claims),
    reviewResponseSchema({ photoIds, claimIds, intentIds: intents.map((i) => i.intentId), slotIds: slots.map((s) => s.partId) }),
    (j) => ReviewOutput.parse(j),
  );

  // Pass 3a: answer the items that conditions depend on, then compute visibility in code.
  const gates = gatekeeperIds(checklist);
  const gateResults = await answer("gatekeepers", items.filter((i) => gates.has(i.itemId)));
  const filledParts = new Set([
    ...gateResults.flatMap((r) => r.value?.partIds ?? []),
    ...assignSlots(slots, photos).filter((s) => s.photoIds.length > 0).map((s) => s.partId),
  ]);
  const visible = visibleItems(checklist, filledParts);

  // Pass 3b: answer the remaining visible items, one parallel call per block. Block names can repeat, so group by index.
  const itemById = new Map(items.map((i) => [i.itemId, i]));
  const batches = checklist.blocks.map((b) =>
    b.segments.flatMap((s) => s.items).flatMap((i) => {
      const item = itemById.get(i.id);
      return item && visible.has(i.id) && !gates.has(i.id) ? [item] : [];
    }),
  );
  const answered = (await Promise.all(batches.map((b, i) => answer(`block_${i + 1}`, b)))).flat();
  const review = await reviewPromise;

  const results = new Map([...gateResults, ...answered].map((r) => [r.itemId, r]));
  const itemResults = items.map((item): ItemResult =>
    visible.has(item.itemId)
      ? results.get(item.itemId)!
      : { itemId: item.itemId, status: "not_applicable", value: null, confidence: 1, evidence: [], candidates: [], rule: "hidden_by_condition", note: "" },
  );

  const subject = new Map(intents.map((i) => [i.intentId, i.subject]));
  const said = new Map<string, string[]>();
  for (const l of review?.intentLinks ?? []) {
    const s = subject.get(l.intentId);
    if (s) said.set(l.partId, [...(said.get(l.partId) ?? []), s]);
  }
  const slotResults = assignSlots(slots, photos, said).map((s): SlotResult =>
    visible.has(s.itemId) ? s : { ...s, status: "not_applicable", photoIds: [], rejected: [], note: "" },
  );

  const flags = hazardFlags(photos);
  for (const f of review?.findings ?? []) {
    const ph = photoEvidence(f.photoIds.filter((id) => isUsable(idx.photos.get(id))), idx);
    const cl = claimEvidence(f.claimIds, idx);
    // Same gate as for answers: no evidence, no flag. A contradiction needs both sides.
    if (f.kind === "contradiction" ? ph.length === 0 || cl.length === 0 : ph.length + cl.length === 0) continue;
    flags.push({ type: f.kind, level: f.level, text: f.text, confidence: f.confidence, evidence: [...ph, ...cl] });
  }
  const rank = { high: 0, medium: 1, low: 2 };
  flags.sort((a, b) => rank[a.level] - rank[b.level] || b.confidence - a.confidence);

  return {
    items: itemResults,
    slots: slotResults,
    flags,
    calls,
    meta: { model: modelTag, promptVersion: STAGE3_PROMPT_VERSION, latencyMs: Math.round(performance.now() - t0) },
  };
}
