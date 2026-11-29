import { answerItems, imageSlots, type Checklist } from "./reonic/checklist.js";
import { indexSegments, type Segment, type Transcript } from "./reonic/transcript.js";
import { runStage1, type PhotoInput } from "./stage1/run.js";
import type { Stage1Result } from "./stage1/schema.js";
import { runStage2 } from "./stage2/run.js";
import type { Stage2Result } from "./stage2/schema.js";
import { runStage3, type HumanLocks, type Stage3Result } from "./stage3/run.js";

export type StageModels = Record<"stage1" | "stage2" | "stage3", { model: string; thinkingLevel?: string }>;

/** The tested defaults. Stage 2 and 3 follow Stage 1 unless they are set separately. */
export function stageModelsFromEnv(env: NodeJS.ProcessEnv = process.env): StageModels {
  const stage1 = { model: env.STAGE1_MODEL || "gemini-4-hydrogen", thinkingLevel: env.STAGE1_THINKING || "LOW" };
  const stage = (n: 2 | 3) => ({ model: env[`STAGE${n}_MODEL`] || stage1.model, thinkingLevel: env[`STAGE${n}_THINKING`] || stage1.thinkingLevel });
  return { stage1, stage2: stage(2), stage3: stage(3) };
}

/** A meeting transcript or a voice note. `sourceId` prefixes its segment and claim ids, so it must be unique per visit. */
export type ConversationSource = { sourceId: string; name: string; transcript: Transcript };

export type PipelineResult = { stage1: Stage1Result[]; conversations: Stage2Result[]; segments: Segment[]; stage3: Stage3Result };

/** Every conversation is extracted on its own (and cached on its own); Stage 3 sees all claims together. */
export function mergeConversations(results: Stage2Result[]): Stage2Result {
  const first = results[0];
  const sum = (f: (r: Stage2Result) => number) => results.reduce((a, r) => a + f(r), 0);
  return {
    sourceId: "all",
    file: results.map((r) => r.file).join(", "),
    status: results.some((r) => r.status === "stage_error") ? "stage_error" : "ok",
    speakers: results.flatMap((r) => r.speakers),
    claims: results.flatMap((r) => r.claims),
    photoIntents: results.flatMap((r) => r.photoIntents),
    summary: results.map((r) => r.summary).filter(Boolean).join("\n\n"),
    error: results.find((r) => r.error)?.error,
    meta: {
      model: first?.meta.model ?? "",
      promptVersion: first?.meta.promptVersion ?? "",
      latencyMs: Math.max(0, ...results.map((r) => r.meta.latencyMs)),
      cached: results.every((r) => r.meta.cached),
      droppedClaims: sum((r) => r.meta.droppedClaims),
    },
  };
}

export async function runPipeline(opts: {
  checklist: Checklist;
  photos: PhotoInput[];
  sources: ConversationSource[];
  locks?: HumanLocks;
  /** Some evidence could not be read (e.g. a failed transcription), so nothing may be reported as "missing". */
  inputsIncomplete?: boolean;
  models: StageModels;
  concurrency?: number;
  useCache?: boolean;
  /** The server uses one folder per visit, so deleting a file can also delete what the model said about it. */
  cacheDir?: string;
  onProgress?: (message: string) => void;
}): Promise<PipelineResult> {
  const { checklist, sources, models, useCache } = opts;
  const items = answerItems(checklist);
  const cacheDir = (stage: number) => (opts.cacheDir ? `${opts.cacheDir}/stage${stage}` : undefined);
  const [stage1, conversations] = await Promise.all([
    runStage1({
      photos: opts.photos,
      slots: imageSlots(checklist),
      ...models.stage1,
      concurrency: opts.concurrency,
      useCache,
      cacheDir: cacheDir(1),
      onResult: (_, done, total) => opts.onProgress?.(`Reading photos ${done}/${total}`),
    }),
    Promise.all(sources.map((s) => runStage2({ sourceId: s.sourceId, file: s.name, transcript: s.transcript, items, ...models.stage2, useCache, cacheDir: cacheDir(2) }))),
  ]);
  opts.onProgress?.("Cross-checking photos and conversation");
  const segments = sources.flatMap((s) => indexSegments(s.transcript, `${s.sourceId}_seg`));
  const stage3 = await runStage3({
    checklist, photos: stage1, conversation: mergeConversations(conversations), segments, locks: opts.locks, inputsIncomplete: opts.inputsIncomplete, ...models.stage3, useCache, cacheDir: cacheDir(3),
  });
  return { stage1, conversations, segments, stage3 };
}
