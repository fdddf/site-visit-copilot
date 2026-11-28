/**
 * Run one visit end to end and print the filled checklist.
 *   pnpm visit <v1|v2|v3> [--checklist <file>] [--no-cache]
 * Writes out/visit-<id>.json.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { answerItems, imageSlots, loadVisit, runVisit, stageModelsFromEnv } from "@svc/core";
import { CONCURRENCY, DIRS, flag, opt } from "./env.js";

const id = process.argv[2];
if (!id || id.startsWith("--")) throw new Error("usage: pnpm visit <id>");
const visit = await loadVisit(id, DIRS);
const r = await runVisit(visit, DIRS, { models: stageModelsFromEnv(), concurrency: CONCURRENCY, checklistPath: opt("checklist"), useCache: !flag("no-cache") });
await mkdir("out", { recursive: true });
await writeFile(`out/visit-${id}.json`, JSON.stringify({ visit: { id, title: visit.title }, ...r }, null, 2));

console.log(`${visit.id}: ${visit.title}\n`);
const results = new Map(r.stage3.items.map((x) => [x.itemId, x]));
for (const item of answerItems(r.checklist)) {
  const x = results.get(item.itemId)!;
  const text = new Map(item.options.map((o) => [o.partId, o.text]));
  const value = x.value ? x.value.text || x.value.partIds.map((p) => text.get(p)).join(" + ") : "—";
  console.log(`${x.status.padEnd(14)} ${item.title.slice(0, 60)}: ${value}  [${x.rule}]${x.note ? `\n${" ".repeat(15)}${x.note}` : ""}`);
}
console.log("\n── photo slots ──");
const slots = new Map(imageSlots(r.checklist).map((s) => [s.partId, s]));
for (const s of r.stage3.slots) console.log(`${s.status.padEnd(14)} ${slots.get(s.partId)!.partTitle}: ${s.photoIds.join(" ") || "—"}${s.note ? `  ${s.note}` : ""}`);
console.log("\n── flags ──");
for (const f of r.stage3.flags)
  console.log(`${f.level.padEnd(7)} ${f.type}: ${f.text} (${f.evidence.map((e) => (e.type === "photo" ? e.photoId : e.claimId)).join(", ")})`);
console.log(`\nStage 3: ${r.stage3.meta.latencyMs}ms · ${r.stage3.calls.map((c) => `${c.name}=${c.ok ? (c.cached ? "cache" : `${c.latencyMs}ms`) : `ERROR ${c.error}`}`).join(" · ")}`);
