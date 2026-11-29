import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { runPipeline, type ConversationSource, type PipelineResult, type StageModels } from "./pipeline.js";
import { loadChecklist, type Checklist } from "./reonic/checklist.js";
import { loadTranscript } from "./reonic/transcript.js";
import { assignPhotoIds } from "./stage1/run.js";
import type { HumanLocks } from "./stage3/run.js";

export type ExpectedItem = { status: string[]; options?: string[]; contains?: string[]; exact?: boolean; anyOf?: boolean; note?: string };
export type ExpectedSlot = { status: string[]; must?: string[]; may?: string[]; mustNot?: string[]; note?: string };
export type VisitFixture = {
  id: string;
  title: string;
  checklist: string;
  transcript: string;
  photos: string[];
  planted: string[];
  expected: { items: Record<string, ExpectedItem>; slots: Record<string, ExpectedSlot>; flags: string[]; mustNotFlag: string[] };
};

export type VisitDirs = { dataDir: string; fixturesDir: string };

/** `reonic:` points into the (uncommitted) Reonic data, `gen:` at generated photos, `fixture:` at our own files. */
export function resolveRef(ref: string, dirs: VisitDirs): string {
  const [scheme, ...rest] = ref.split(":");
  const path = rest.join(":");
  if (scheme === "reonic") return join(dirs.dataDir, path);
  if (scheme === "gen") return join(dirs.fixturesDir, "generated", path);
  if (scheme === "fixture") return join(dirs.fixturesDir, path);
  throw new Error(`Unknown file reference: ${ref}`);
}

export async function loadVisit(id: string, dirs: VisitDirs): Promise<VisitFixture> {
  // h1, h2, …: held-out conversations that were never used to adjust prompts or rules.
  return JSON.parse(await readFile(join(dirs.fixturesDir, id.startsWith("h") ? "heldout" : "visits", `${id}.json`), "utf8")) as VisitFixture;
}

export type VisitResult = PipelineResult & { checklist: Checklist };

/** The raw inputs of a fixture. Never includes `visit.expected`. */
export async function visitInputs(visit: VisitFixture, dirs: VisitDirs, checklistPath?: string) {
  const transcriptPath = resolveRef(visit.transcript, dirs);
  // transcript-2.json → t2, so citations match the ids used in the fixtures.
  const sourceId = `t${basename(transcriptPath).match(/\d+/)?.[0] ?? "1"}`;
  const source: ConversationSource = { sourceId, name: basename(transcriptPath), transcript: await loadTranscript(transcriptPath) };
  return {
    checklist: await loadChecklist(checklistPath ?? resolveRef(visit.checklist, dirs)),
    photos: assignPhotoIds(visit.photos.map((p) => resolveRef(p, dirs))),
    sources: [source],
  };
}

export async function runVisit(
  visit: VisitFixture,
  dirs: VisitDirs,
  opts: { models: StageModels; concurrency?: number; checklistPath?: string; locks?: HumanLocks; useCache?: boolean },
): Promise<VisitResult> {
  const { checklistPath, ...rest } = opts;
  const inputs = await visitInputs(visit, dirs, checklistPath);
  return { checklist: inputs.checklist, ...(await runPipeline({ ...inputs, ...rest })) };
}
