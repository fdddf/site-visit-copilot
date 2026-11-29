/**
 * Score the pipeline against the hand-written ground truth in fixtures/visits.
 *   pnpm eval [--visits v1,v2,v3] [--no-cache]
 * Writes out/eval.json. A "wrong fill" is the dangerous error: a wrong value, or a value where none was justified.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import {
  answerItems, clickhouseInsert, imageSlots, loadVisit, runVisit, spanRows, stageModelsFromEnv, STAGE1_PROMPT_VERSION, STAGE2_PROMPT_VERSION, STAGE3_PROMPT_VERSION,
} from "@svc/core";
import { CONCURRENCY, DIRS, flag, opt } from "./env.js";

const STATUS: Record<string, string> = { filled: "filled in", missing: "marked as missing", conflict: "shown as a conflict", needs_human: "left for the planner", stage_error: "failed", not_applicable: "hidden" };
const say = (status: string) => STATUS[status] ?? status;
const either = (list: string[]) => list.join(" or ");

type Check = { got?: string; expected?: string; visit: string; kind: "item" | "slot" | "flag" | "no_flag"; name: string; pass: boolean; wrongFill: boolean; detail: string; confidence?: number };
const checks: Check[] = [];
const models = stageModelsFromEnv();
let stageErrors = 0;
const runId = randomUUID();
const prompts = [STAGE1_PROMPT_VERSION, STAGE2_PROMPT_VERSION, STAGE3_PROMPT_VERSION].join(" ");

for (const id of (opt("visits") ?? "v1,v2,v3").split(",")) {
  const visit = await loadVisit(id, DIRS);
  const result = await runVisit(visit, DIRS, { models, concurrency: CONCURRENCY, useCache: !flag("no-cache") });
  const { checklist, stage1, conversations, stage3 } = result;
  await clickhouseInsert("agent_spans", spanRows(`eval:${id}`, runId, result));
  stageErrors += stage1.filter((p) => p.status !== "ok").length + conversations.filter((c) => c.status !== "ok").length + stage3.calls.filter((c) => !c.ok).length;
  console.log(`${id}: stage 3 took ${stage3.meta.latencyMs}ms (${stage3.calls.filter((c) => c.cached).length}/${stage3.calls.length} calls cached)`);

  const items = new Map(answerItems(checklist).map((i) => [i.itemId, i]));
  const results = new Map(stage3.items.map((i) => [i.itemId, i]));
  for (const [itemId, exp] of Object.entries(visit.expected.items)) {
    const item = items.get(itemId);
    const got = results.get(itemId);
    if (!item || !got) throw new Error(`${id}: expected item ${itemId} is not in the checklist`);
    const text = new Map(item.options.map((o) => [o.partId, o.text]));
    const chosen = got.value?.partIds.map((p) => text.get(p) ?? p) ?? [];
    let valueOk = true;
    if (got.value) {
      if (exp.options) valueOk = chosen.length > 0 && chosen.every((c) => exp.options!.includes(c)) && (!exp.exact || chosen.length === exp.options.length);
      else if (exp.contains) {
        const norm = (s: string) => s.toLowerCase().replace(/\s+/g, "");
        valueOk = exp.contains.every((c) => norm(got.value!.text).includes(norm(c)));
      } else valueOk = false; // nothing should have been filled in
    }
    const statusOk = exp.status.includes(got.status);
    checks.push({
      visit: id, kind: "item", name: item.title, pass: statusOk && valueOk, wrongFill: got.value !== null && !valueOk, confidence: got.value ? got.confidence : undefined,
      got: `${say(got.status)}${got.value ? `: ${got.value.text || chosen.join(" + ")}` : ""}`,
      expected: `${either(exp.status.map(say))}${exp.options ? `: ${exp.options.join(exp.exact ? " + " : " or ")}` : ""}`,
      detail: `got ${got.status} "${got.value ? got.value.text || chosen.join(" + ") : "—"}" [${got.rule}], expected ${exp.status.join("|")} ${(exp.options ?? exp.contains ?? ["—"]).join(" / ")}`,
    });
  }

  const slotDefs = new Map(imageSlots(checklist).map((s) => [s.partId, s]));
  const slots = new Map(stage3.slots.map((s) => [s.partId, s]));
  const file = new Map(stage1.map((p) => [p.photoId, p.file]));
  for (const [partId, exp] of Object.entries(visit.expected.slots)) {
    const got = slots.get(partId);
    if (!got) throw new Error(`${id}: expected slot ${partId} is not in the checklist`);
    const files = got.photoIds.map((p) => file.get(p)!);
    const lacking = (exp.must ?? []).filter((f) => !files.includes(f));
    const forbidden = (exp.mustNot ?? []).filter((f) => files.includes(f));
    const statusOk = exp.status.includes(got.status);
    checks.push({
      visit: id, kind: "slot", name: slotDefs.get(partId)!.partTitle, pass: statusOk && !lacking.length && !forbidden.length,
      wrongFill: forbidden.length > 0 || (got.status === "filled" && !statusOk),
      got: `${say(got.status)} with ${got.photoIds.length} photos`, expected: either(exp.status.map(say)),
      detail: `got ${got.status} [${got.photoIds.join(" ")}], expected ${exp.status.join("|")}${lacking.length ? `, lacks ${lacking}` : ""}${forbidden.length ? `, must not contain ${forbidden}` : ""}`,
    });
  }

  const types = new Set(stage3.flags.map((f) => f.type));
  for (const t of visit.expected.flags) checks.push({ visit: id, kind: "flag", name: t, pass: types.has(t), wrongFill: false, got: "not raised", expected: "raised", detail: "flag not raised" });
  for (const t of visit.expected.mustNotFlag) checks.push({ visit: id, kind: "no_flag", name: t, pass: !types.has(t), wrongFill: false, got: "raised", expected: "not raised", detail: "false alarm" });
}

console.log("\n── failures ──");
for (const c of checks.filter((c) => !c.pass)) console.log(`${c.wrongFill ? "WRONG FILL" : "miss      "} ${c.visit} ${c.kind} ${c.name}: ${c.detail}`);

console.log("\n── score ──");
for (const kind of ["item", "slot", "flag", "no_flag"] as const) {
  const k = checks.filter((c) => c.kind === kind);
  console.log(`${kind.padEnd(8)} ${k.filter((c) => c.pass).length}/${k.length}`);
}
const filled = checks.filter((c) => c.kind === "item" && c.confidence !== undefined);
for (const [lo, hi] of [[0, 0.75], [0.75, 0.9], [0.9, 1.01]] as const) {
  const b = filled.filter((c) => c.confidence! >= lo && c.confidence! < hi);
  if (b.length) console.log(`confidence ${lo.toFixed(2)}–${Math.min(hi, 1).toFixed(2)}: ${b.filter((c) => !c.wrongFill).length}/${b.length} values correct`);
}
const wrong = checks.filter((c) => c.wrongFill).length;
console.log(`wrong fills: ${wrong} · stage errors: ${stageErrors}`);

await mkdir("out", { recursive: true });
await writeFile("out/eval.json", JSON.stringify({ models, checks }, null, 2));
// Shown under "Quality", also in the cloud. Answers are only included where a check failed.
if (!opt("visits") && !stageErrors)
  await writeFile("fixtures/eval-report.json", `${JSON.stringify({
    model: models.stage3.model,
    checks: checks.map(({ visit, kind, name, pass, wrongFill, got, expected }) => ({ visit, kind, name, pass, wrongFill, ...(pass ? {} : { got, expected }) })),
  }, null, 1)}\n`);
await clickhouseInsert("eval_results", checks.map((c) => ({
  run_id: runId, model: models.stage3.model, prompts, visit_id: c.visit, kind: c.kind, name: c.name, pass: c.pass, wrong_fill: c.wrongFill, confidence: c.confidence ?? null,
})));
if (stageErrors) process.exitCode = 1;
