import { readFile } from "node:fs/promises";
import type {
  Checklist,
  ChecklistBlock,
  ChecklistItem,
  ChecklistSegment,
  ImageItem,
  ImagePart,
} from "./checklist.types.js";

export type * from "./checklist.types.js";

export async function loadChecklist(path: string): Promise<Checklist> {
  const raw = JSON.parse(await readFile(path, "utf8")) as Checklist;
  if (!raw || !Array.isArray(raw.blocks)) throw new Error(`Not a checklist: ${path}`);
  return raw;
}

/** Where an item lives in the tree; used for prompts, UI breadcrumbs and conditional evaluation order. */
export type ItemLocation = {
  blockIndex: number;
  segmentIndex: number;
  itemIndex: number;
  block: ChecklistBlock;
  segment: ChecklistSegment;
  item: ChecklistItem;
};

/** Walks the checklist in display order (the order conditions are allowed to reference). */
export function* walkItems(checklist: Checklist): Generator<ItemLocation> {
  for (const [blockIndex, block] of checklist.blocks.entries()) {
    for (const [segmentIndex, segment] of block.segments.entries()) {
      for (const [itemIndex, item] of segment.items.entries()) {
        yield { blockIndex, segmentIndex, itemIndex, block, segment, item };
      }
    }
  }
}

/** Item types the AI may never write: display-only items and human signatures. */
export const NON_FILLABLE_TYPES = new Set<ChecklistItem["type"]>([
  "Title",
  "Description",
  "PlannedLayout",
  "Datasheets",
  "ComponentList",
  "CircuitPlan",
  "Signature",
]);

export function isFillable(item: ChecklistItem): boolean {
  return !NON_FILLABLE_TYPES.has(item.type);
}

/** One photo upload slot: an ImagePart, with enough context to describe it to a model. */
export type ImageSlot = {
  partId: string;
  itemId: string;
  blockName: string;
  segmentName: string;
  itemTitle: string;
  partTitle: string;
  /** Everything the checklist says about this photo, for the model. */
  description: string;
  /** The same for people: without short labels that only name the photo again. */
  help: string;
  required: boolean;
  maxAttachments: number;
};

function photoHelp(itemText: string, partText: string): string {
  const [item, part] = [itemText, partText].map((t) => t.replace(/\s+/g, " ").trim()) as [string, string];
  const isLabel = part.split(" ").length <= 4 && !/[.!?]$/.test(part);
  if (!item || !part || isLabel) return item || part;
  return `${/[.!?]$/.test(item) ? item : `${item}.`} ${part}`;
}

export function imageSlots(checklist: Checklist): ImageSlot[] {
  const slots: ImageSlot[] = [];
  for (const { block, segment, item } of walkItems(checklist)) {
    if (item.type !== "Image") continue;
    const img = item as ImageItem;
    for (const part of img.parts as ImagePart[]) {
      if (part.allowedAttachmentType === "Pdf") continue; // photos can't go there
      slots.push({
        partId: part.id,
        itemId: img.id,
        blockName: block.name,
        segmentName: segment.name,
        itemTitle: img.title,
        partTitle: part.title,
        description: [img.description, part.description].filter(Boolean).join(" ").trim(),
        help: photoHelp(img.description ?? "", part.description ?? ""),
        required: part.required,
        maxAttachments: part.maxAttachments,
      });
    }
  }
  return slots;
}

export function describeSlot(s: ImageSlot): string {
  const title = s.partTitle && s.partTitle !== s.itemTitle ? `${s.itemTitle} — ${s.partTitle}` : s.itemTitle;
  const desc = s.description ? ` (${s.description.replace(/\s+/g, " ").slice(0, 200)})` : "";
  return `${s.partId}: [${s.blockName} › ${s.segmentName}] ${title}${desc}`;
}

/** A fillable non-image item (Radio, Checkbox, Freetext) as a model should see it. */
export type AnswerItem = {
  itemId: string;
  type: "Radio" | "Checkbox" | "Freetext";
  blockName: string;
  segmentName: string;
  title: string;
  description: string;
  options: Array<{ partId: string; text: string }>;
};

export function answerItems(checklist: Checklist): AnswerItem[] {
  const out: AnswerItem[] = [];
  for (const { block, segment, item } of walkItems(checklist)) {
    if (item.type !== "Radio" && item.type !== "Checkbox" && item.type !== "Freetext") continue;
    const it = item as Extract<ChecklistItem, { type: "Radio" | "Checkbox" | "Freetext" }>;
    out.push({
      itemId: it.id,
      type: it.type,
      blockName: block.name,
      segmentName: segment.name,
      title: it.title,
      description: it.description ?? "",
      options: "parts" in it ? it.parts.map((p) => ({ partId: p.id, text: p.text })) : [],
    });
  }
  return out;
}

export function describeAnswerItem(a: AnswerItem): string {
  const opts = a.options.length ? ` options: ${a.options.map((o) => `"${o.text}"`).join(", ")}` : "";
  const desc = a.description ? ` — ${a.description.replace(/\s+/g, " ").slice(0, 160)}` : "";
  return `${a.itemId}: [${a.blockName} › ${a.segmentName}] (${a.type}) ${a.title}${desc}${opts}`;
}
