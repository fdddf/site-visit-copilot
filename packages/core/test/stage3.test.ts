import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  answerItems, applyLock, applyVerdict, assignSlots, isCustomerConfirmed, decideItem, gatekeeperIds, hazardFlags, imageSlots, loadChecklist, visibleItems, withoutClaimIds,
  type AnswerItem, type Claim, type EvidenceIndex, type ModelItem, type Stage1Result,
} from "../src/index.js";

const checklist = await loadChecklist(fileURLToPath(new URL("../../../fixtures/checklists/conditional.json", import.meta.url)));

const photo = (photoId: string, o: { usable?: boolean; slots?: Array<[string, number, string?]>; hazards?: string[]; error?: boolean } = {}): Stage1Result =>
  ({
    photoId, file: `${photoId}.jpg`, sha256: "", meta: {}, status: o.error ? "stage_error" : "ok",
    output: o.error ? undefined : {
      category: "other", secondaryCategories: [], caption: "", observations: [],
      quality: { usable: o.usable ?? true, issues: [], note: o.usable === false ? "blurry" : "" },
      slotMatches: (o.slots ?? []).map(([partId, confidence, unmet = ""]) => ({ partId, confidence, reason: "", unmet })),
      hazards: (o.hazards ?? []).map((type) => ({ type, confidence: 0.9, note: type })),
    },
  }) as unknown as Stage1Result;

const claim = (claimId: string, o: Partial<Claim> = {}): Claim =>
  ({ claimId, kind: "statement", speakerRole: "homeowner", grounded: true, segmentIds: ["seg"], quote: "q", topic: "other", about: "this_customer", customerPosition: "none", customerConfirmed: false, ...o }) as Claim;

const idx: EvidenceIndex = {
  photos: new Map([["good", photo("good")], ["bad", photo("bad", { usable: false })]]),
  claims: new Map([
    ["said", claim("said")],
    ["measured", claim("measured", { kind: "observation", speakerRole: "consultant" })],
    ["wanted", claim("wanted", { topic: "products_wanted", customerPosition: "confirmed", customerConfirmed: true })],
    ["pitched", claim("pitched", { topic: "products_wanted", speakerRole: "consultant", customerPosition: "open" })],
    ["sooner", claim("sooner", { topic: "timeline", customerPosition: "open", sourceId: "t1", timeSeconds: 10 })],
    ["later", claim("later", { topic: "timeline", kind: "correction", customerPosition: "confirmed", customerConfirmed: true, sourceId: "t1", timeSeconds: 90 })],
    ["proposedBefore", claim("proposedBefore", { topic: "timeline", speakerRole: "consultant", customerPosition: "open", sourceId: "t1", timeSeconds: 10 })],
    ["refused", claim("refused", { topic: "products_wanted", customerPosition: "declined" })],
    ["ungrounded", claim("ungrounded", { grounded: false })],
  ]),
};
const item = (type: AnswerItem["type"]): AnswerItem => ({
  itemId: "i", type, blockName: "", segmentName: "", title: "", description: "",
  options: type === "Freetext" ? [] : [{ partId: "a", text: "A" }, { partId: "b", text: "B" }],
});
const none = { partIds: [] as string[], text: "", confidence: 0 };
const P = (part: string, confidence = 0.9, photoIds = ["good"]) => ({ partIds: [part], text: "", photoIds, confidence });
const S = (part: string, confidence = 0.9, claimIds = ["said"]) => ({ partIds: [part], text: "", claimIds, confidence });
const model = (o: Partial<ModelItem>): ModelItem => ({
  itemId: "i", physical: true, customerChoice: false, photo: { ...none, photoIds: [] }, speech: { ...none, claimIds: [] },
  relation: "single_source", speechConflict: "none", combined: { partIds: [], text: "" }, note: "", ...o,
});
const decide = (o: Partial<ModelItem>, type: AnswerItem["type"] = "Radio") => {
  const r = decideItem(item(type), model(o), idx);
  return [r.status, r.value?.partIds ?? null, r.rule];
};

test("no evidence is missing; no model answer is an error, not missing", () => {
  assert.deepEqual(decide({}), ["missing", null, "no_evidence"]);
  assert.equal(decideItem(item("Radio"), undefined, idx).status, "stage_error");
});

test("answers without valid evidence are never filled", () => {
  assert.deepEqual(decide({ speech: S("a", 0.9, ["ungrounded"]) }), ["needs_human", null, "no_valid_evidence"]);
  assert.deepEqual(decide({ photo: P("a", 0.9, ["invented"]) }), ["needs_human", null, "no_valid_evidence"]);
  assert.deepEqual(decide({ photo: P("a", 0.9, ["bad"]) }), ["needs_human", null, "unusable_photo"]);
});

test("options of other items are rejected", () => {
  assert.deepEqual(decide({ speech: S("not-mine") }), ["missing", null, "no_evidence"]);
});

test("a clear photo beats a homeowner's statement but stays a conflict with both candidates", () => {
  assert.deepEqual(decide({ photo: P("a"), speech: S("b"), relation: "contradict" }), ["conflict", ["a"], "clear_photo_beats_speech"]);
  assert.equal(decideItem(item("Radio"), model({ photo: P("a"), speech: S("b") }), idx).candidates.length, 2);
});

test("differing Radio options are a conflict even if the model says they agree", () => {
  assert.equal(decide({ photo: P("a"), speech: S("b"), relation: "agree" })[0], "conflict");
});

test("unclear photo vs. speech needs a human; a measurement beats a photo; intent prefers the conversation", () => {
  assert.deepEqual(decide({ photo: P("a", 0.7), speech: S("b") }), ["needs_human", null, "unclear_photo_vs_speech"]);
  assert.deepEqual(decide({ photo: P("a"), speech: S("b", 0.9, ["measured"]) }), ["conflict", ["b"], "on_site_observation_beats_photo"]);
  assert.deepEqual(decide({ photo: P("a"), speech: S("b"), physical: false }), ["conflict", ["b"], "intent_prefers_conversation"]);
});

test("low confidence, ambiguous choices and disagreeing speakers are not silently filled", () => {
  assert.equal(decide({ speech: S("a", 0.4) })[0], "needs_human");
  assert.equal(decide({ speech: { ...S("a"), partIds: ["a", "b"] } })[2], "ambiguous_choice");
  assert.deepEqual(decide({ speech: S("a"), speechConflict: "unresolved" }), ["conflict", ["a"], "speakers_disagree"]);
});

test("complementary checkbox evidence is combined", () => {
  assert.deepEqual(decide({ photo: P("a"), speech: S("b"), relation: "complementary" }, "Checkbox"), ["filled", ["a", "b"], "sources_combined"]);
});

test("slots: unusable photos stay out, the cap holds, and failed calls are not 'missing'", () => {
  const slots = imageSlots(checklist);
  const id = "tile-photo-1";
  assert.deepEqual(assignSlots(slots, [photo("p1", { slots: [[id, 0.7]] }), photo("p2", { slots: [[id, 0.9]] })])[0]!.photoIds, ["p2"]);
  const retake = assignSlots(slots, [photo("p1", { usable: false, slots: [[id, 0.9]] })])[0]!;
  assert.deepEqual([retake.status, retake.photoIds, retake.rejected.length], ["needs_human", [], 1]);
  assert.equal(assignSlots(slots, [photo("p1", { slots: [[id, 0.3]] })])[0]!.status, "missing");
  assert.equal(assignSlots(slots, [photo("p1", { error: true })])[0]!.status, "stage_error");
  assert.match(assignSlots(slots, [], new Map([[id, ["spare tile"]]]))[0]!.note, /spare tile/);
});

test("conditions: blocks and items appear with their gatekeeper, and hidden answers don't count", () => {
  assert.deepEqual([...gatekeeperIds(checklist)].sort(), ["fuel", "scope"]);
  const vis = (...parts: string[]) => [...visibleItems(checklist, new Set(parts))];
  assert.deepEqual(vis(), ["scope"]);
  assert.deepEqual(vis("scope-pv"), ["scope", "pitch", "tile-photo"]);
  assert.deepEqual(vis("scope-hp", "fuel-oil"), ["scope", "fuel", "oil-tanks", "sign"]);
  assert.deepEqual(vis("scope-hp", "fuel-gas"), ["scope", "fuel", "sign"]);
  assert.deepEqual(vis("fuel-oil"), ["scope"]);
});

test("slots: a photo that misses a written requirement needs a human and says why", () => {
  const s = assignSlots(imageSlots(checklist), [photo("p1", { slots: [["tile-photo-1", 0.9, "meter number not visible"]] })])[0]!;
  assert.deepEqual([s.status, s.photoIds, s.rejected[0]!.reason], ["needs_human", [], "meter number not visible"]);
});

test("the verifier can only withdraw an answer, and an unverified answer is not trusted", () => {
  const filled = decideItem(item("Radio"), model({ speech: S("a") }), idx);
  assert.equal(applyVerdict(filled, { supported: true, reason: "" }), filled);
  const rejected = applyVerdict(filled, { supported: false, reason: "different question" });
  assert.deepEqual([rejected.status, rejected.value, rejected.note, rejected.candidates.length], ["needs_human", null, "different question", 1]);
  assert.equal(applyVerdict(filled, undefined).rule, "not_verified");
  const missing = decideItem(item("Radio"), model({}), idx);
  assert.equal(applyVerdict(missing, { supported: true, reason: "" }).status, "missing");
});

test("a human answer stays, and only evidence added later raises an alert", () => {
  const ai = decideItem(item("Radio"), model({ photo: P("a") }), idx);
  const lock = (seen: string[], part = "b") => applyLock(item("Radio"), ai, { value: { partIds: [part], text: "" }, seen });
  assert.deepEqual([lock(["good"]).value?.partIds, lock(["good"]).rule, lock(["good"]).revalidationAlert], [["b"], "human_lock", undefined]);
  assert.match(lock([]).revalidationAlert ?? "", /after your decision/);
  assert.equal(lock([], "a").revalidationAlert, undefined);
  assert.equal(applyLock(item("Radio"), ai, { value: null, seen: ["good"] }).status, "missing");
});

test("claim ids are removed from texts for planners", () => {
  assert.equal(withoutClaimIds("Old meter (t3_c022) and one meter (t3_c024, note1_c001). Pipe (copper)."), "Old meter and one meter. Pipe (copper).");
  assert.equal(withoutClaimIds("The box is closed in photo_003 (photo_003, t1_c016)."), "The box is closed in the photo.");
  assert.equal(withoutClaimIds("Photos 002 and photo_004 show it; photo_002 indicates"), "Photos 002 and the photo show it; the photo indicates");
});

test("signatures are never offered to the model", () => {
  assert.ok(!answerItems(checklist).some((i) => i.itemId === "sign"));
});

test("hazards are grouped per type, but separate existing systems stay separate", () => {
  const flags = hazardFlags([photo("p1", { hazards: ["screw_in_fuses", "existing_system"] }), photo("p2", { hazards: ["screw_in_fuses", "existing_system"] })]);
  assert.equal(flags.filter((f) => f.type === "screw_in_fuses").length, 1);
  assert.equal(flags.find((f) => f.type === "screw_in_fuses")!.evidence.length, 2);
  assert.equal(flags.filter((f) => f.type === "existing_system").length, 2);
});

test("a consultant's proposal never becomes the customer's wish", () => {
  const choice = (claimIds: string[], o: Partial<ModelItem> = {}) => decide({ physical: false, customerChoice: true, speech: S("a", 0.95, claimIds), ...o });
  assert.deepEqual(choice(["wanted"]), ["filled", ["a"], "conversation_only"]);
  assert.deepEqual(choice(["pitched"]), ["needs_human", null, "customer_not_confirmed"]);
  assert.deepEqual(choice(["refused"]), ["needs_human", null, "customer_declined"]);
  assert.equal(choice(["sooner", "later"])[0], "filled"); // the customer changed their mind
  assert.equal(choice(["proposedBefore", "later"])[2], "customer_not_confirmed");
  // One unconfirmed part stops a mixed answer, and so does having no position at all.
  assert.deepEqual(choice(["wanted", "pitched"]), ["needs_human", null, "customer_not_confirmed"]);
  assert.deepEqual(choice(["said"]), ["needs_human", null, "customer_not_confirmed"]);
  // Also when the model doesn't recognise the question as the customer's choice, and a photo can't replace their words.
  assert.deepEqual(choice(["pitched"], { customerChoice: false }), ["needs_human", null, "customer_not_confirmed"]);
  assert.deepEqual(choice([], { photo: P("a"), speech: { ...none, claimIds: [] } }), ["needs_human", null, "no_valid_evidence"]);
  const kept = decideItem(item("Radio"), model({ customerChoice: true, speech: S("a", 0.9, ["pitched"]) }), idx).candidates[0];
  assert.deepEqual([kept?.source, kept?.partIds], ["proposal", ["a"]]);
});

test("the customer's agreement is only accepted if the customer says it", () => {
  const check = (position: string, customerRole?: string, singleSpeaker = false) => isCustomerConfirmed({ position, customerRole, ownerRole: "consultant", singleSpeaker });
  assert.equal(check("confirmed", "homeowner"), true);
  assert.equal(check("confirmed", "household_member"), true);
  assert.equal(check("confirmed", "consultant"), false);
  assert.equal(check("confirmed", "other"), false);
  assert.equal(check("confirmed"), false);
  assert.equal(check("open", "homeowner"), false);
  assert.equal(check("reported", undefined, true), true); // a voice note
  assert.equal(check("reported", undefined, false), false);
});

test("conflicting statements are only settled by a correction, an on-site check or a document", () => {
  assert.equal(decide({ speech: S("a"), speechConflict: "resolved" })[2], "speakers_disagree");
  assert.equal(decide({ speech: S("a", 0.9, ["said", "measured"]), speechConflict: "resolved" })[0], "filled");
});
