import { readFile } from "node:fs/promises";

/** Reonic transcript format: anonymised speakers, one entry per utterance. */
export type Transcript = { meetingName?: string; segments: Array<{ timeSeconds: number; speaker: string; text: string }> };

/** A transcript segment with a stable id assigned before any model call. */
export type Segment = { segmentId: string; index: number; timeSeconds: number; speaker: string; text: string };

export async function loadTranscript(path: string): Promise<Transcript> {
  const t = JSON.parse(await readFile(path, "utf8")) as Transcript;
  if (!Array.isArray(t?.segments)) throw new Error(`Not a transcript: ${path}`);
  return t;
}

export function indexSegments(t: Transcript, prefix = "seg"): Segment[] {
  return t.segments.map((s, index) => ({ segmentId: `${prefix}_${String(index).padStart(3, "0")}`, index, ...s }));
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

export function renderSegments(segs: Segment[]): string {
  return segs.map((s) => `[${s.segmentId} ${clock(s.timeSeconds)} ${s.speaker}] ${s.text}`).join("\n");
}

/** Loose match for verifying that a model's quote really comes from the cited segments. */
export function normalizeForMatch(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}
