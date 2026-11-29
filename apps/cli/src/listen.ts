/**
 * Check how well speakers are told apart, on speech generated from a held-out conversation.
 *   pnpm listen [--visit h1]
 * Generated voices are clean and don't talk over each other, so a real living room is harder.
 */
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { loadTranscript, loadVisit, normalizeForMatch, resolveRef, stageModelsFromEnv, synthesizeWav, transcribeConversation } from "@svc/core";
import { DIRS, opt } from "./env.js";

const VOICES = ["So1JQqkLvBzUhTIP", "MsHBgVs7A2gIyIaY", "POBHtemksfWQbng0"];
const id = opt("visit") ?? "h1";
const truth = await loadTranscript(resolveRef((await loadVisit(id, DIRS)).transcript, DIRS));
const dir = `out/listen/${id}`;
await mkdir(dir, { recursive: true });
const speakers = [...new Set(truth.segments.map((s) => s.speaker))];
const names: string[] = [];
for (const [i, s] of truth.segments.entries()) {
  const name = `${String(i).padStart(3, "0")}.wav`;
  if (!(await readFile(`${dir}/${name}`).catch(() => null)))
    await writeFile(`${dir}/${name}`, new Uint8Array(await synthesizeWav(s.text, VOICES[speakers.indexOf(s.speaker)])));
  names.push(`file '${name}'`);
}
await writeFile(`${dir}/list.txt`, names.join("\n"));
// The same format as the phone records: AAC, mono, 32 kbit/s.
execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "concat", "-i", `${dir}/list.txt`, "-ac", "1", "-ar", "24000", "-c:a", "aac", "-b:a", "32k", `${dir}/all.m4a`]);

const t0 = performance.now();
const heard = await transcribeConversation({ bytes: new Uint8Array(await readFile(`${dir}/all.m4a`)), mime: "audio/mp4" }, stageModelsFromEnv().stage2);
console.log(`${((performance.now() - t0) / 1000).toFixed(1)} s, ${heard.segments.length} utterances\n`);
for (const s of heard.segments) console.log(`${String(s.timeSeconds).padStart(4)}s ${s.speaker}: ${s.text}`);

// Every heard utterance is matched to the line it shares most words with, then to that line's real speaker.
const words = (t: string) => new Set(normalizeForMatch(t).split(" "));
const pairs = heard.segments.map((h) => {
  const w = words(h.text);
  const score = (t: string) => { const other = words(t); return [...w].filter((x) => other.has(x)).length / Math.sqrt(other.size * w.size); };
  return [h.speaker, truth.segments.reduce((a, b) => (score(b.text) > score(a.text) ? b : a)).speaker] as const;
});
const majority = new Map([...new Set(pairs.map((p) => p[0]))].map((h) => {
  const real = pairs.filter((p) => p[0] === h).map((p) => p[1]);
  return [h, speakers.reduce((a, b) => (real.filter((x) => x === b).length > real.filter((x) => x === a).length ? b : a))];
}));
console.log(`\nspeakers: ${majority.size} heard, ${speakers.length} real · turns with the right speaker: ${pairs.filter(([h, real]) => majority.get(h) === real).length}/${pairs.length}`);
