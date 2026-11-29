import type { AnswerItem, ImageSlot } from "../reonic/checklist.js";
import type { Stage1Result } from "../stage1/schema.js";
import { CUSTOMER_ROLES, type Claim } from "../stage2/schema.js";
import type { AnswerValue, Candidate, Evidence, Flag, HumanLock, ItemResult, ModelItem, SlotResult } from "./schema.js";

/** Model confidences are poorly calibrated: these are starting points, to be checked against the evals. */
export const CLEAR_PHOTO = 0.75;
export const MIN_CONFIDENCE = 0.6;
export const MIN_SLOT_CONFIDENCE = 0.6;
export const MIN_FLAG_CONFIDENCE = 0.5;

/** Backstop in case the model doesn't recognise a question as the customer's choice. */
const CHOICE_TOPICS: readonly string[] = ["products_wanted", "desired_system_size", "timeline", "financing_budget"];

/** Checked on site or in writing: outweighs what somebody remembers or estimates. */
const isStrongSpeech = (c: Claim) => (c.kind === "observation" && c.speakerRole === "consultant") || c.speakerRole === "document";

export type EvidenceIndex = { photos: Map<string, Stage1Result>; claims: Map<string, Claim> };

export const isUsable = (p?: Stage1Result) => p?.status === "ok" && p.output?.quality.usable === true;

export function photoEvidence(ids: string[], idx: EvidenceIndex): Evidence[] {
  return [...new Set(ids)].flatMap((id) => {
    const p = idx.photos.get(id);
    return p ? [{ type: "photo" as const, photoId: id, file: p.file }] : [];
  });
}

export function claimEvidence(ids: string[], idx: EvidenceIndex): Evidence[] {
  return [...new Set(ids)].flatMap((id) => {
    const c = idx.claims.get(id);
    return c?.grounded
      ? [{ type: "transcript" as const, claimId: id, segmentIds: c.segmentIds, timeSeconds: c.timeSeconds, quote: c.quote, speakerRole: c.speakerRole }]
      : [];
  });
}

/**
 * Turns the model's two readings of an item into a final status. The model proposes, this function decides:
 * nothing is filled without valid evidence, and every outcome names the rule that produced it.
 */
export function decideItem(item: AnswerItem, m: ModelItem | undefined, idx: EvidenceIndex): ItemResult {
  const own = new Set(item.options.map((o) => o.partId));
  const isChoice = item.type !== "Freetext";
  const clean = (v: AnswerValue): AnswerValue =>
    isChoice ? { partIds: [...new Set(v.partIds)].filter((id) => own.has(id)), text: "" } : { partIds: [], text: v.text.trim() };
  const hasValue = (v: AnswerValue) => (isChoice ? v.partIds.length > 0 : v.text.length > 0);
  const same = (a: AnswerValue, b: AnswerValue) => a.partIds.length === b.partIds.length && a.partIds.every((id) => b.partIds.includes(id));

  const result = (
    status: ItemResult["status"],
    rule: string,
    value: AnswerValue | null,
    used: Candidate[],
    candidates: Candidate[],
    note = withoutClaimIds(m?.note ?? ""),
  ): ItemResult => ({
    itemId: item.itemId,
    status,
    rule,
    value,
    note,
    candidates,
    evidence: used.flatMap((c) => c.evidence),
    confidence: value && used.length ? Math.max(...used.map((c) => c.confidence)) : 0,
  });

  if (!m) return result("stage_error", "no_model_answer", null, [], [], "The model returned nothing for this item. Retry.");

  const photoIds = m.photo.photoIds.filter((id) => isUsable(idx.photos.get(id)));
  const photo: Candidate = { source: "photo", ...clean(m.photo), confidence: m.photo.confidence, evidence: photoEvidence(photoIds, idx) };
  const speech: Candidate = { source: "conversation", ...clean(m.speech), confidence: m.speech.confidence, evidence: claimEvidence(m.speech.claimIds, idx) };
  const cited = m.speech.claimIds.flatMap((id) => idx.claims.get(id) ?? []).filter((c) => c.grounded);
  const customerChoice = m.customerChoice || cited.some((c) => CHOICE_TOPICS.includes(c.topic) && c.customerPosition !== "none");
  // A picture can't show what the customer wants.
  const p = !customerChoice && hasValue(photo) && photo.evidence.length > 0 ? photo : undefined;
  const s = hasValue(speech) && speech.evidence.length > 0 ? speech : undefined;
  const candidates = [p, s].filter((c) => c !== undefined);
  const val = (c: AnswerValue): AnswerValue => ({ partIds: c.partIds, text: c.text });

  if (!p && !s) {
    if (hasValue(photo) && m.photo.photoIds.some((id) => idx.photos.has(id) && !isUsable(idx.photos.get(id))))
      return result("needs_human", "unusable_photo", null, [], [], "Only an unusable photo shows this. Retake the photo or check by hand.");
    if (hasValue(photo) || hasValue(speech))
      return result("needs_human", "no_valid_evidence", null, [], [], "An answer was suggested without valid evidence, so it was not filled in.");
    return result("missing", "no_evidence", null, [], []);
  }

  // What the customer wants needs the customer's own words. One unconfirmed part is enough to stop a mixed answer.
  if (customerChoice && s) {
    // A customer may change their mind, so their confirmed correction replaces what they said before, but not a proposal by someone else.
    const replaced = (c: Claim) =>
      !c.customerConfirmed && CUSTOMER_ROLES.includes(c.speakerRole ?? "") &&
      cited.some((x) => x.customerConfirmed && x.kind === "correction" && x.sourceId === c.sourceId && (x.timeSeconds ?? 0) > (c.timeSeconds ?? 0));
    const positions = cited.filter((c) => c.customerPosition !== "none" && !replaced(c));
    const confirmed = positions.length > 0 && positions.every((c) => c.customerConfirmed);
    if (!confirmed) {
      const declined = positions.some((c) => c.customerPosition === "declined");
      return result("needs_human", declined ? "customer_declined" : "customer_not_confirmed", null, [], [{ ...s, source: "proposal" }],
        declined ? "The customer turned down at least part of this." : "This was proposed, but the customer didn't clearly agree. Ask them before planning with it.");
    }
  }

  // Radio is single choice: two options from one source means that source did not decide.
  if (item.type === "Radio" && candidates.some((c) => c.partIds.length > 1))
    return result("needs_human", "ambiguous_choice", null, [], candidates);

  if (p && s) {
    // For Radio, different options are a contradiction whatever the model called it.
    const contradict = item.type === "Radio" ? !same(p, s) : m.relation === "contradict";
    if (contradict) {
      if (!m.physical) return result("conflict", "intent_prefers_conversation", val(s), [s, p], candidates);
      const measured = cited.some((c) => c.kind === "observation" && c.speakerRole === "consultant");
      // A consultant's on-site measurement beats an estimate from a picture.
      if (measured) return result("conflict", "on_site_observation_beats_photo", val(s), [s, p], candidates);
      if (p.confidence >= CLEAR_PHOTO) return result("conflict", "clear_photo_beats_speech", val(p), [p, s], candidates);
      return result("needs_human", "unclear_photo_vs_speech", null, [], candidates);
    }
  }

  // Not contradicting: one source, both agreeing, or both adding something (checkbox union, merged text).
  let value: AnswerValue;
  if (p && s) {
    if (item.type === "Checkbox") value = { partIds: [...new Set([...p.partIds, ...s.partIds])], text: "" };
    else if (item.type === "Radio") value = val(s);
    else value = hasValue(clean(m.combined)) ? clean(m.combined) : val(s);
  } else value = val((p ?? s)!);

  const best = Math.max(...candidates.map((c) => c.confidence));
  if (best < MIN_CONFIDENCE) return result("needs_human", "low_confidence", null, [], candidates);
  // "Resolved" needs something that can settle it: a correction, an on-site check or a document.
  const unsettled = m.speechConflict === "resolved" && m.physical && !cited.some((c) => c.kind === "correction" || isStrongSpeech(c));
  if ((m.speechConflict === "unresolved" || unsettled) && s) return result("conflict", "speakers_disagree", value, candidates, candidates);
  return result("filled", p && s ? "sources_combined" : p ? "photo_only" : "conversation_only", value, candidates, candidates);
}

/** The verifier can only take an answer away, never add or change one. The rejected reading stays available as a candidate. */
export function applyVerdict(r: ItemResult, verdict: { supported: boolean; reason: string } | undefined): ItemResult {
  if (r.status !== "filled" || verdict?.supported) return r;
  if (!verdict) return { ...r, status: "needs_human", rule: "not_verified", value: null, confidence: 0, note: "This answer could not be double-checked. Please confirm it." };
  return { ...r, status: "needs_human", rule: "verifier_rejected", value: null, confidence: 0, note: verdict.reason };
}

/**
 * Human decisions are never overwritten. The planner already weighed what they could see, so only evidence
 * added after the decision that points to a different answer raises an alert.
 */
export function applyLock(item: AnswerItem, result: ItemResult, lock: HumanLock | undefined): ItemResult {
  if (!lock) return result;
  const { value } = lock;
  const key = (v: AnswerValue | null) => [...(v?.partIds ?? [])].sort().join();
  const differs = item.type !== "Freetext" && result.value !== null && key(value) !== key(result.value);
  const seen = new Set(lock.seen);
  const isNew = (e: Evidence) => !seen.has(e.type === "photo" ? e.photoId : e.claimId.slice(0, e.claimId.lastIndexOf("_")));
  const { revalidationAlert: _, ...rest } = result;
  return {
    ...rest,
    status: value ? "filled" : "missing",
    value,
    confidence: 1,
    rule: "human_lock",
    lockedByHuman: true,
    ...(differs && result.evidence.some(isNew) ? { revalidationAlert: "Evidence added after your decision points to a different answer. Please check." } : {}),
  };
}

/** Ids like (t3_c024) help the model cite, but mean nothing to a planner, who sees the evidence itself. */
export const withoutClaimIds = (text: string) =>
  text
    .replace(/\s*\((?:(?:[a-z]+\d+_c\d+|photo_\d+)(?:,\s*|\s+and\s+)?)+\)/g, "")
    .replace(/\b(?:in |on )?photos? photo_\d+(?:(?:,\s*|\s+and\s+)photo_\d+)*/gi, (m) => (/^(in|on) /i.test(m) ? `${m.split(" ")[0]} the photo` : "the photo"))
    .replace(/\bphoto_\d+(?:(?:,\s*|\s+and\s+)photo_\d+)*/g, "the photo");

/** Deterministic photo-to-slot assignment: usable photos above the threshold, best first, capped per slot. */
export function assignSlots(slots: ImageSlot[], photos: Stage1Result[], intents: Map<string, string[]> = new Map()): SlotResult[] {
  const failed = photos.filter((p) => p.status === "stage_error").length;
  return slots.map((slot) => {
    const matches = photos
      .flatMap((photo) => {
        const hit = (photo.output?.slotMatches ?? []).find((x) => x.partId === slot.partId);
        return hit ? [{ photo, confidence: hit.confidence, unmet: hit.unmet.trim() }] : [];
      })
      .filter((x) => x.confidence >= MIN_SLOT_CONFIDENCE)
      .sort((a, b) => b.confidence - a.confidence);
    const usable = matches.filter((x) => isUsable(x.photo) && !x.unmet);
    const rejected = matches
      .filter((x) => !usable.includes(x))
      .map((x) => ({ photoId: x.photo.photoId, reason: x.unmet || x.photo.output?.quality.note || "Photo quality too low" }));
    const base = { partId: slot.partId, itemId: slot.itemId, required: slot.required, rejected };
    const photoIds = usable.slice(0, slot.maxAttachments).map((x) => x.photo.photoId);
    if (photoIds.length) return { ...base, status: "filled", photoIds, note: "" };
    if (rejected.length) return { ...base, status: "needs_human", photoIds, note: `Retake needed: ${rejected[0]!.reason}` };
    // With failed photo calls we can't claim that a photo is missing.
    if (failed) return { ...base, status: "stage_error", photoIds, note: `${failed} photo(s) could not be analysed. Retry before treating this as missing.` };
    const said = intents.get(slot.partId) ?? [];
    return {
      ...base,
      status: "missing",
      photoIds,
      note: said.length ? `The conversation mentions taking this photo (${said.join("; ")}), but it is not among the uploads.` : "No matching photo.",
    };
  });
}

const FLAG_LEVEL: Record<string, Flag["level"]> = {
  asbestos_suspected: "high",
  old_meter_cabinet: "high",
  screw_in_fuses: "high",
  no_free_meter_space: "medium",
  main_fuse_hidden: "medium",
  roof_damage: "medium",
  existing_system: "medium",
};

/** Photo hazards become planner flags whether or not the checklist has a field for them. One flag per type. */
export function hazardFlags(photos: Stage1Result[]): Flag[] {
  const flags = new Map<string, Flag>();
  const hits = photos
    .flatMap((p) => (p.output?.hazards ?? []).map((h) => ({ ...h, photo: p })))
    .filter((h) => h.confidence >= MIN_FLAG_CONFIDENCE)
    .sort((a, b) => b.confidence - a.confidence);
  for (const h of hits) {
    const ev: Evidence = { type: "photo", photoId: h.photo.photoId, file: h.photo.file };
    // "existing_system" and "other" cover unrelated things (wallbox, collectors), so they stay one flag per photo.
    const key = h.type === "existing_system" || h.type === "other" ? `${h.type}:${h.photo.photoId}` : h.type;
    const seen = flags.get(key);
    if (seen) seen.evidence.push(ev);
    else flags.set(key, { type: h.type, level: FLAG_LEVEL[h.type] ?? "low", text: h.note, confidence: h.confidence, evidence: [ev] });
  }
  return [...flags.values()];
}
