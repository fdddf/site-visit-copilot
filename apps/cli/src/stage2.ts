/**
 * Stage 2 over one or more transcripts.
 *   pnpm stage2 [--transcripts a.json,b.json] [--checklist <file>] [--no-cache]
 * Writes out/stage2.json and prints claims grouped by checklist item.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { answerItems, loadChecklist, loadTranscript, requireModel, runStage2 } from "@svc/core";
import { DATA_DIR, flag, opt } from "./env.js";

const checklistPath = opt("checklist") ?? join(DATA_DIR, "checklist.example.en.json");
const files = (opt("transcripts") ?? [1, 2, 3].map((n) => join(DATA_DIR, `transcript-${n}.json`)).join(",")).split(",");

const items = answerItems(await loadChecklist(checklistPath));
const model = process.env.STAGE2_MODEL || requireModel("STAGE1_MODEL");
const thinkingLevel = process.env.STAGE2_THINKING || process.env.STAGE1_THINKING || undefined;
console.log(`checklist: ${items.length} answer items · model ${model} thinking=${thinkingLevel ?? "default"}\n`);

const results = await Promise.all(
  files.map(async (file, i) =>
    runStage2({ sourceId: `t${i + 1}`, file, transcript: await loadTranscript(file), items, model, thinkingLevel, useCache: !flag("no-cache") }),
  ),
);

await mkdir("out", { recursive: true });
await writeFile("out/stage2.json", JSON.stringify({ checklist: checklistPath, model, results }, null, 2));

const title = new Map(items.map((it) => [it.itemId, `${it.segmentName} › ${it.title}`]));
for (const r of results) {
  console.log(`════ ${r.sourceId} ${r.file}  ${r.status}  ${r.meta.cached ? "(cache)" : `${r.meta.latencyMs}ms`}`);
  if (r.status !== "ok") {
    console.log(`  STAGE_ERROR ${r.error}\n`);
    continue;
  }
  console.log(`  speakers: ${r.speakers.map((s) => `${s.speaker}=${s.role}`).join(", ")}`);
  console.log(`  summary: ${r.summary}`);
  const ungrounded = r.claims.filter((c) => !c.grounded).length;
  console.log(`  ${r.claims.length} claims (${ungrounded} ungrounded quotes, ${r.meta.droppedClaims} dropped) · ${r.photoIntents.length} photo intents`);
  const byItem = new Map<string, typeof r.claims>();
  for (const c of r.claims) for (const id of c.relatedItemIds.length ? c.relatedItemIds : ["—"]) byItem.set(id, [...(byItem.get(id) ?? []), c]);
  for (const [id, cs] of byItem) {
    console.log(`  ▸ ${title.get(id) ?? "(no checklist item)"}`);
    for (const c of cs)
      console.log(`      ${c.grounded ? " " : "?"}${c.kind.padEnd(11)} ${c.speakerRole?.padEnd(16) ?? ""} ${c.suggestedOption ? `[${c.suggestedOption}] ` : ""}${c.text}  (${c.segmentIds.join(",")})`);
  }
  console.log(`  📷 ${r.photoIntents.map((p) => `${p.subject}${p.retake ? " (retake)" : ""}`).join(" · ")}\n`);
}
if (results.some((r) => r.status !== "ok")) process.exitCode = 1;
