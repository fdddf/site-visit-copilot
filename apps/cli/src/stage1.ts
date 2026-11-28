/**
 * Stage 1 over a folder of photos.
 *   pnpm stage1 [--images <dir>] [--checklist <file>] [--limit N] [--no-cache] [--dry-run]
 * Writes out/stage1.json and prints a per-slot summary.
 */
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assignPhotoIds, imageSlots, loadChecklist, requireModel, runStage1, stage1Prompt, type Stage1Result } from "@svc/core";
import { DATA_DIR, flag, opt } from "./env.js";

const imagesDir = opt("images") ?? join(DATA_DIR, "Hackathon Images");
const checklistPath = opt("checklist") ?? join(DATA_DIR, "checklist.example.en.json");
const limit = Number(opt("limit") ?? Infinity);

const checklist = await loadChecklist(checklistPath);
const slots = imageSlots(checklist);
const files = (await readdir(imagesDir)).filter((f) => /\.(jpe?g|png|webp|heic)$/i.test(f)).sort().slice(0, limit);
const photos = assignPhotoIds(files.map((f) => join(imagesDir, f)));

console.log(`checklist: ${checklistPath} → ${slots.length} photo slots`);
console.log(`photos:    ${imagesDir} → ${photos.length} photos`);

if (flag("dry-run")) {
  console.log(`\nprompt (${stage1Prompt(slots).length} chars):\n${stage1Prompt(slots)}`);
  process.exit(0);
}

const model = requireModel("STAGE1_MODEL");
const concurrency = Number(process.env.STAGE1_CONCURRENCY ?? 8);
const thinkingLevel = process.env.STAGE1_THINKING || undefined;
console.log(`model:     ${model}  thinking=${thinkingLevel ?? "default"}  (concurrency ${concurrency})\n`);

const t0 = performance.now();
const results = await runStage1({
  photos,
  slots,
  model,
  thinkingLevel,
  concurrency,
  useCache: !flag("no-cache"),
  onResult: (r, done, total) => {
    const o = r.output;
    const line =
      r.status === "ok" && o
        ? `${o.category.padEnd(26)} ${o.quality.usable ? "  " : "⚠ "}${o.quality.issues.join(",").padEnd(20)} ${o.hazards.map((h) => `!${h.type}`).join(" ")}`
        : `STAGE_ERROR ${r.error}`;
    console.log(`[${String(done).padStart(2)}/${total}] ${r.photoId} ${r.meta.cached ? "(cache)" : `${r.meta.latencyMs}ms`.padEnd(7)} ${line}`);
  },
});
const secs = ((performance.now() - t0) / 1000).toFixed(1);

await mkdir("out", { recursive: true });
await writeFile("out/stage1.json", JSON.stringify({ checklist: checklistPath, model, results }, null, 2));

// Slot view: which photos landed where, and which required slots stayed empty.
const bySlot = new Map<string, Stage1Result[]>();
for (const r of results) for (const m of r.output?.slotMatches ?? []) bySlot.set(m.partId, [...(bySlot.get(m.partId) ?? []), r]);
console.log("\n── slots ──");
for (const s of slots) {
  const hits = bySlot.get(s.partId) ?? [];
  const mark = hits.length ? "✓" : s.required ? "✗ MISSING" : "· empty";
  console.log(`${mark.padEnd(10)} ${s.segmentName} › ${s.itemTitle}${s.partTitle !== s.itemTitle ? ` — ${s.partTitle}` : ""}  ${hits.map((h) => h.photoId).join(" ")}`);
}

const hazards = results.flatMap((r) => (r.output?.hazards ?? []).filter((h) => h.confidence >= 0.5).map((h) => ({ ...h, photoId: r.photoId })));
console.log("\n── hazards (conf ≥ 0.5) ──");
for (const h of hazards.sort((a, b) => b.confidence - a.confidence)) console.log(`${h.type.padEnd(22)} ${h.confidence.toFixed(2)} ${h.photoId}  ${h.note}`);

const errors = results.filter((r) => r.status === "stage_error").length;
const unusable = results.filter((r) => r.output && !r.output.quality.usable).length;
const tokensIn = results.reduce((a, r) => a + (r.meta.cached ? 0 : (r.meta.inputTokens ?? 0)), 0);
console.log(`\n${results.length} photos in ${secs}s · ${errors} stage errors · ${unusable} unusable · ${tokensIn} input tokens (uncached) → out/stage1.json`);
if (errors) process.exitCode = 1;
