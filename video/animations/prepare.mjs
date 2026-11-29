// Collects scene lengths and word times from the voice-over (run ../narrate.py first), and the diagrams.
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
const out = new URL("../../out/video/", import.meta.url);
const read = (path) => JSON.parse(readFileSync(new URL(path, out), "utf8"));
const timing = read("timing.json");
const scenes = Object.fromEntries(["5min", "2min"].map((cut) => [cut, Object.fromEntries(timing[cut].segments.map((s) => [s.id, {
  frames: s.frames,
  words: read(`voice/${s.id}.json`).words.map((w) => ({ text: w.text.trim(), start: Number(w.start.toFixed(3)) })),
}]))]));
writeFileSync(new URL("./src/timing.json", import.meta.url), `${JSON.stringify(scenes)}\n`);
for (const name of ["architecture", "workflow"]) copyFileSync(new URL(`../diagrams/${name}.svg`, import.meta.url), new URL(`./public/${name}.svg`, import.meta.url));
