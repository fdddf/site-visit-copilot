import { readFile } from "node:fs/promises";
import { basename, extname } from "node:path";
import { generateJson } from "../llm/gemini.js";
import type { ImageSlot } from "../reonic/checklist.js";
import { JsonCache, mapPool, sha256 } from "../util.js";
import { STAGE1_PROMPT_VERSION, stage1Prompt } from "./prompt.js";
import { Stage1ModelOutput, stage1ResponseSchema, type Stage1Result } from "./schema.js";

export type PhotoInput = { photoId: string; path: string };

const MIME: Record<string, string> = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".heic": "image/heic" };

/** Stable ids assigned before any model call: photo_001, photo_002, … in the given order. */
export function assignPhotoIds(paths: string[]): PhotoInput[] {
  return paths.map((path, i) => ({ photoId: `photo_${String(i + 1).padStart(3, "0")}`, path }));
}

export async function runStage1(opts: {
  photos: PhotoInput[];
  slots: ImageSlot[];
  model: string;
  thinkingLevel?: string;
  concurrency?: number;
  cacheDir?: string;
  useCache?: boolean;
  onResult?: (r: Stage1Result, done: number, total: number) => void;
}): Promise<Stage1Result[]> {
  const cache = new JsonCache(opts.cacheDir ?? ".cache/stage1");
  const slotIds = opts.slots.map((s) => s.partId);
  const slotSet = new Set(slotIds);
  const prompt = stage1Prompt(opts.slots);
  const schema = stage1ResponseSchema(slotIds);
  // The cache key covers everything that changes the answer: image bytes, model, prompt version, slot set.
  const slotsKey = sha256(slotIds.join(",")).slice(0, 12);
  let done = 0;

  return mapPool(opts.photos, opts.concurrency ?? 8, async ({ photoId, path }) => {
    const bytes = await readFile(path);
    const hash = sha256(bytes);
    const modelTag = `${opts.model}${opts.thinkingLevel ? `@${opts.thinkingLevel}` : ""}`;
    const key = `${hash}-${modelTag.replace(/[^\w.@-]/g, "_")}-${STAGE1_PROMPT_VERSION}-${slotsKey}`;
    const base = { photoId, file: basename(path), sha256: hash };
    let result: Stage1Result;

    const hit = opts.useCache === false ? undefined : await cache.get<Stage1Result>(key);
    if (hit?.status === "ok") {
      result = { ...hit, ...base, meta: { ...hit.meta, cached: true } };
    } else {
      try {
        const res = await generateJson({
          model: opts.model,
          thinkingLevel: opts.thinkingLevel,
          schema,
          parts: [
            { inlineData: { mimeType: MIME[extname(path).toLowerCase()] ?? "image/jpeg", data: bytes.toString("base64") } },
            { text: prompt },
          ],
        });
        const output = Stage1ModelOutput.parse(res.json);
        // Code-side guard: drop any slot id that isn't in this checklist (the schema enum should already prevent it).
        output.slotMatches = output.slotMatches.filter((m) => slotSet.has(m.partId));
        result = {
          ...base,
          status: "ok",
          output,
          meta: { model: modelTag, promptVersion: STAGE1_PROMPT_VERSION, latencyMs: res.latencyMs, cached: false, inputTokens: res.inputTokens, outputTokens: res.outputTokens },
        };
        await cache.set(key, result);
      } catch (err) {
        // A failed call is a stage_error, never "no photo": the UI offers a retry instead of flagging a gap.
        result = {
          ...base,
          status: "stage_error",
          error: err instanceof Error ? err.message : String(err),
          meta: { model: modelTag, promptVersion: STAGE1_PROMPT_VERSION, latencyMs: 0, cached: false },
        };
      }
    }
    opts.onResult?.(result, ++done, opts.photos.length);
    return result;
  });
}
