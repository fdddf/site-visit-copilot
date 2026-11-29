import { answerItems, imageSlots } from "@svc/core";
import type { AssetRow, VisitRow } from "./visits.js";

/** The filled checklist in the format Reonic suggests: one entry per item or photo slot, plus flags for the planner. */
export function exportVisit(visit: VisitRow, assets: AssetRow[]) {
  if (!visit.result) return undefined;
  const { items, slots, flags } = visit.result.stage3;
  const defs = new Map(answerItems(visit.checklist).map((i) => [i.itemId, i]));
  const slotDefs = new Map(imageSlots(visit.checklist).map((s) => [s.partId, s]));
  const byLabel = new Map(assets.map((a) => [a.label, a]));
  const photo = (label: string) => ({ id: byLabel.get(label)?.id, file: byLabel.get(label)?.name ?? label, sha256: byLabel.get(label)?.sha256 });
  type Ev = (typeof items)[number]["evidence"][number];
  const evidence = (e: Ev) =>
    e.type === "photo" ? { type: "photo", ...photo(e.photoId) } : { type: "transcript", segments: e.segmentIds, timeSeconds: e.timeSeconds, quote: e.quote };
  return {
    format: "site-visit-copilot/1",
    visit: {
      id: visit.id, externalId: visit.external_id, customer: visit.customer_name, address: visit.address, visitedAt: visit.scheduled_at, visitedBy: visit.assignee_name,
      status: visit.status, approvedAt: visit.approved_at,
    },
    checklistType: visit.checklist.type,
    items: Object.fromEntries(
      items.map((r) => {
        const def = defs.get(r.itemId);
        return [r.itemId, {
          title: def?.title, status: r.status, selectedPartIds: r.value?.partIds ?? [],
          value: r.value ? r.value.text || def?.options.filter((o) => r.value!.partIds.includes(o.partId)).map((o) => o.text) : null,
          decidedBy: r.lockedByHuman ? "planner" : "ai", rule: r.rule, confidence: r.confidence, evidence: r.evidence.map(evidence), note: r.note || undefined,
        }];
      }),
    ),
    photos: Object.fromEntries(
      slots.map((s) => [s.partId, {
        itemId: s.itemId, title: slotDefs.get(s.partId)?.partTitle, status: s.status, required: s.required, files: s.photoIds.map(photo), note: s.note || undefined,
      }]),
    ),
    flags: flags.map((f) => ({ level: f.level, type: f.type, text: f.text, evidence: f.evidence.map(evidence) })),
  };
}
