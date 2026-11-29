import { createHash } from "node:crypto";
import { synthesizeWav, type ImageSlot } from "@svc/core";
import type { Storage } from "./storage.js";
import type { NextStep, PhotoCheck } from "./visits.js";

const clean = (text: string) => text.replace(/\s*\(.*?\)/g, "").replace(/[*_#•]/g, " ").replace(/\s+/g, " ").trim();
const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

/** Short enough to hear while aiming the camera: the subject, then as much of the instructions as fits. */
export function spokenShot(slot: Pick<ImageSlot, "partTitle" | "itemTitle" | "help">): string {
  const title = clean(slot.partTitle || slot.itemTitle);
  let help = "";
  // A sentence ends where a space follows. The dots in "1.8.0" belong to the number and must never get lost.
  for (const part of clean(slot.help).split(/(?<=[.!?])\s+/)) {
    // Many checklists only repeat the title as the description.
    if (title.toLowerCase().includes(part.trim().replace(/[.!?]+$/, "").toLowerCase())) continue;
    if ((help + part).length > 180) break;
    help += ` ${part}`;
  }
  return [sentence(title), help.trim() && sentence(help.trim())].filter(Boolean).join(" ");
}

export function spokenCheck(check: PhotoCheck, slot: Pick<ImageSlot, "partTitle" | "itemTitle"> | undefined): string {
  if (check.verdict === "ok") return "That works.";
  const subject = slot ? `: ${clean(slot.partTitle || slot.itemTitle)}` : "";
  return `Please take this photo again${subject}. ${sentence(clean(check.message).slice(0, 160))}`;
}

/** Read aloud in the customer's home, so it names open photos and questions, never hazards or costs. */
export function spokenSteps(analysed: boolean, steps: NextStep[]): string {
  if (!analysed) return "This visit has not been checked yet.";
  if (!steps.length) return "Everything is covered. You can finish the visit.";
  const names = (filter: (s: NextStep) => boolean) => [...new Set(steps.filter(filter).map((s) => clean(s.title)))].slice(0, 5).join(", ");
  const missing = names((s) => s.kind === "photo" && !s.retake);
  const retake = names((s) => s.kind === "photo" && s.retake);
  const ask = names((s) => s.kind === "question");
  return [missing && `Photos still missing: ${missing}.`, retake && `Please retake: ${retake}.`, ask && `Please ask about: ${ask}.`].filter(Boolean).join(" ");
}

/** Changes when the words or the voice change, so phones can keep the audio until then. */
export const speechKey = (text: string) =>
  createHash("sha256").update(`${process.env.GRADIUM_VOICE_ID ?? ""}|${text}`).digest("hex").slice(0, 32);

/** Every company with the same checklist hears the same instructions, so each one is only generated once. */
export class Speech {
  private running = new Map<string, Promise<Uint8Array<ArrayBuffer>>>();
  constructor(private storage: Storage, private synthesize: (text: string) => Promise<ArrayBuffer> = synthesizeWav) {}

  async instruction(text: string): Promise<Uint8Array<ArrayBuffer>> {
    const key = `speech/${speechKey(text)}.wav`;
    const stored = await this.storage.get(key).catch(() => undefined);
    if (stored) return stored;
    let job = this.running.get(key);
    if (!job) {
      job = this.say(text).then(async (audio) => {
        await this.storage.put(key, audio).catch((err: unknown) => console.error("[speech]", err));
        return audio;
      }).finally(() => this.running.delete(key));
      this.running.set(key, job);
    }
    return job;
  }
  /** Feedback depends on the photo, so it isn't kept. */
  async say(text: string): Promise<Uint8Array<ArrayBuffer>> {
    return new Uint8Array(await this.synthesize(text));
  }
}
