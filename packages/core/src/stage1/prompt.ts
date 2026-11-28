import { describeSlot, type ImageSlot } from "../reonic/checklist.js";
import { OBSERVATION_KEYS } from "./schema.js";

/** Bump when the prompt or schema changes: it is part of the cache key. */
export const STAGE1_PROMPT_VERSION = "s1-v3";

export function stage1Prompt(slots: ImageSlot[]): string {
  const obs = Object.entries(OBSERVATION_KEYS)
    .map(([k, hint]) => `- ${k}: ${hint}`)
    .join("\n");
  return `You are an experienced German solar / heat-pump site surveyor reviewing ONE photo from a home site visit.
Describe only what is visible in this photo. Never guess what is outside the frame. If something is unclear, say so with a low confidence or leave it out.

## 1. Category
Pick the single best category, plus secondary categories if the photo clearly shows more than one subject.

## 2. Quality check
List every issue that would make a planner ask for a retake: blur, glare/reflection, a finger in the frame, too dark, a closed cover or obstruction hiding the subject, too far away, subject cropped, label/meter number unreadable.
usable=false if the photo cannot serve its purpose.

## 3. Checklist photo slots
Which of these upload slots should this photo go into? Only list slots it really fits (often 1, sometimes 0 or 2). If the photo shows the right subject but misses something the slot text explicitly requires (for example it asks for a closed cover and the cover is open, or a required sticker, label or number is not visible), still list the slot and name the missing requirement in unmet. Otherwise unmet is "". Judge only requirements written in the slot text; "if present" makes one optional. Slots with the same title in different blocks are separate slots; list each that fits.
${slots.map(describeSlot).join("\n")}

## 4. Observations
Report facts a planner needs, using these keys (value vocabulary is a hint):
${obs}
Only report a key if the photo shows evidence for it.

## 5. Hazards
Flag things that are expensive or dangerous if missed on installation day:
- asbestos_suspected: corrugated fibre-cement roof sheets (old "Eternit"-style), especially pre-1993 buildings.
- old_meter_cabinet: wooden mounting board, old enclosure, no space for a modern meter.
- screw_in_fuses: ceramic screw-in (Diazed/Neozed) fuses instead of circuit breakers.
- no_free_meter_space, main_fuse_hidden (service connection box closed/sealed so the main fuse rating can't be read),
- roof_damage, shading, tight_outdoor_space, difficult_indoor_access, existing_system (existing PV, solar thermal, wallbox).
Confidence is your honest probability that the hazard is really present.`;
}
