import { z } from "zod";
import { answerItems, walkItems, type AnswerItem, type AnswerValue, type Checklist, type Transcript } from "@svc/core";

/** Detects the type from the bytes: names and Content-Type come from the client and can't be trusted. */
export function imageType(b: Uint8Array): { ext: string; mime: string } | undefined {
  const ascii = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { ext: ".jpg", mime: "image/jpeg" };
  if (b[0] === 0x89 && ascii(1, 4) === "PNG") return { ext: ".png", mime: "image/png" };
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return { ext: ".webp", mime: "image/webp" };
  return undefined;
}

/** Recordings people already have. The transcription service reads all of these. */
export function audioType(b: Uint8Array): { ext: string; mime: string } | undefined {
  const ascii = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  if (isWav(b)) return { ext: ".wav", mime: "audio/wav" };
  // The same container also holds HEIC and AVIF pictures.
  if (ascii(4, 8) === "ftyp" && !/^(hei|hev|mif|msf|avi)/.test(ascii(8, 12))) return { ext: ".m4a", mime: "audio/mp4" };
  if (ascii(0, 3) === "ID3" || (b[0] === 0xff && ((b[1] ?? 0) & 0xe6) === 0xe2)) return { ext: ".mp3", mime: "audio/mpeg" };
  if (ascii(0, 4) === "OggS") return { ext: ".ogg", mime: "audio/ogg" };
  if (ascii(0, 4) === "fLaC") return { ext: ".flac", mime: "audio/flac" };
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return { ext: ".webm", mime: "audio/webm" };
  return undefined;
}

export function documentType(b: Uint8Array): { ext: string; mime: string } | undefined {
  if (String.fromCharCode(...b.subarray(0, 5)) === "%PDF-") return { ext: ".pdf", mime: "application/pdf" };
  const image = imageType(b);
  if (image) return image;
  // Text has no signature: accept it only if it is valid UTF-8 without control characters.
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(b);
    return b.length <= 200_000 && text.trim() && !/[\u0000-\u0008\u000e-\u001f]/.test(text) ? { ext: ".txt", mime: "text/plain" } : undefined;
  } catch {
    return undefined;
  }
}

export const isWav = (b: Uint8Array) => b.length > 44 && String.fromCharCode(...b.subarray(0, 4), ...b.subarray(8, 12)) === "RIFFWAVE";

const id = z.string().min(1).max(100);
const part = z.looseObject({ id });
const condition = z
  .object({
    action: z.enum(["show", "hide"]),
    condition: z.object({ type: z.literal("partFilled"), filled: z.boolean(), itemId: id, partId: id }),
  })
  .optional();
const base = { id, title: z.string().default(""), description: z.string().default(""), conditionalAction: condition };
const item = z.union([
  z.looseObject({ ...base, type: z.enum(["Radio", "Checkbox"]), parts: z.array(part.extend({ text: z.string() })).max(100) }),
  z.looseObject({
    ...base,
    type: z.literal("Image"),
    parts: z
      .array(
        part.extend({
          title: z.string(), description: z.string().default(""), required: z.boolean().default(false),
          maxAttachments: z.number().int().min(1).max(50).default(10), allowedAttachmentType: z.string().default("Image"),
        }),
      )
      .max(100),
  }),
  z.looseObject({ ...base, type: z.enum(["Freetext", "Signature", "Title", "Description", "PlannedLayout", "Datasheets", "ComponentList", "CircuitPlan"]) }),
]);
const checklistSchema = z.looseObject({
  blocks: z
    .array(
      z.looseObject({
        name: z.string(), conditionalAction: condition,
        segments: z.array(z.looseObject({ name: z.string(), conditionalAction: condition, items: z.array(item).max(200) })).max(50),
      }),
    )
    .min(1)
    .max(50),
});

export function parseChecklist(json: unknown): Checklist {
  const checklist = checklistSchema.parse(json) as unknown as Checklist;
  const ids = [...walkItems(checklist)].map((x) => x.item.id);
  if (ids.length > 500) throw new Error("A checklist can have at most 500 items");
  if (new Set(ids).size !== ids.length) throw new Error("Item ids in the checklist must be unique");
  return checklist;
}

const transcriptSchema = z.object({
  meetingName: z.string().max(200).optional(),
  segments: z.array(z.object({ timeSeconds: z.number(), speaker: z.string().max(100), text: z.string().max(5000) })).min(1).max(3000),
});
export const parseTranscript = (json: unknown): Transcript => transcriptSchema.parse(json);

const valueSchema = z.object({ value: z.object({ partIds: z.array(z.string()).max(100), text: z.string().max(5000) }).nullable() });

/** A human answer must still be a valid answer to that item. */
export function parseAnswer(checklist: Checklist, itemId: string, json: unknown): AnswerValue | null {
  const target: AnswerItem | undefined = answerItems(checklist).find((i) => i.itemId === itemId);
  if (!target) throw new Error("This item can't be filled in here");
  const { value } = valueSchema.parse(json);
  if (!value) return null;
  if (target.type === "Freetext") return value.text.trim() ? { partIds: [], text: value.text.trim() } : null;
  const partIds = [...new Set(value.partIds)];
  if (partIds.some((p) => !target.options.some((o) => o.partId === p))) throw new Error("Unknown option");
  if (target.type === "Radio" && partIds.length > 1) throw new Error("Only one option can be selected");
  return partIds.length ? { partIds, text: "" } : null;
}
