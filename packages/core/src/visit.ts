import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { answerItems, imageSlots, loadChecklist, type Checklist } from "./reonic/checklist.js";
import { indexSegments, loadTranscript } from "./reonic/transcript.js";
import { assignPhotoIds, runStage1 } from "./stage1/run.js";
import type { Stage1Result } from "./stage1/schema.js";
import { runStage2 } from "./stage2/run.js";
import type { Stage2Result } from "./stage2/schema.js";
import { runStage3, type HumanLocks, type Stage3Result } from "./stage3/run.js";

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
  return JSON.parse(await readFile(join(dirs.fixturesDir, "visits", `${id}.json`), "utf8")) as VisitFixture;
}

export type StageModels = Record<"stage1" | "stage2" | "stage3", { model: string; thinkingLevel?: string }>;
export type VisitResult = { checklist: Checklist; stage1: Stage1Result[]; stage2: Stage2Result; stage3: Stage3Result };

/** Full pipeline for one visit. Never reads `visit.expected`. */
export async function runVisit(
  visit: VisitFixture,
  dirs: VisitDirs,
  opts: { models: StageModels; concurrency?: number; checklistPath?: string; locks?: HumanLocks; useCache?: boolean },
): Promise<VisitResult> {
  const checklist = await loadChecklist(opts.checklistPath ?? resolveRef(visit.checklist, dirs));
  const transcriptPath = resolveRef(visit.transcript, dirs);
  const transcript = await loadTranscript(transcriptPath);
  // transcript-2.json → t2, so citations match the ids used in the fixtures.
  const sourceId = `t${basename(transcriptPath).match(/\d+/)?.[0] ?? "1"}`;
  const { useCache } = opts;

  const [stage1, stage2] = await Promise.all([
    runStage1({
      photos: assignPhotoIds(visit.photos.map((p) => resolveRef(p, dirs))),
      slots: imageSlots(checklist),
      ...opts.models.stage1,
      concurrency: opts.concurrency,
      useCache,
    }),
    runStage2({ sourceId, file: transcriptPath, transcript, items: answerItems(checklist), ...opts.models.stage2, useCache }),
  ]);
  const stage3 = await runStage3({ checklist, photos: stage1, conversation: stage2, segments: indexSegments(transcript, `${sourceId}_seg`), locks: opts.locks, ...opts.models.stage3, useCache });
  return { checklist, stage1, stage2, stage3 };
}
