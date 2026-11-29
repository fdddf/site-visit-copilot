import { z } from "zod";

export type ItemStatus = "filled" | "missing" | "conflict" | "needs_human" | "not_applicable" | "stage_error";

export type Evidence =
  | { type: "photo"; photoId: string; file: string }
  | { type: "transcript"; claimId: string; segmentIds: string[]; timeSeconds?: number; quote: string; speakerRole?: string };

export type AnswerValue = { partIds: string[]; text: string };

/** One side of the argument, kept so the planner can pick it with one click. */
export type Candidate = AnswerValue & { source: "photo" | "conversation" | "proposal"; confidence: number; evidence: Evidence[] };

export type ItemResult = {
  itemId: string;
  status: ItemStatus;
  value: AnswerValue | null;
  confidence: number;
  evidence: Evidence[];
  candidates: Candidate[];
  /** Which policy rule decided the status; makes every outcome explainable and testable. */
  rule: string;
  note: string;
  lockedByHuman?: boolean;
  revalidationAlert?: string;
};

export type SlotResult = {
  partId: string;
  itemId: string;
  status: ItemStatus;
  required: boolean;
  photoIds: string[];
  /** Photos that match the slot but can't be used; the planner sees why a retake is needed. */
  rejected: Array<{ photoId: string; reason: string }>;
  note: string;
};

export type Flag = {
  type: string;
  level: "high" | "medium" | "low";
  text: string;
  confidence: number;
  evidence: Evidence[];
};

/** An answer set by a planner (null = deliberately empty), and the photos and conversations that existed at that time. */
export type HumanLock = { value: AnswerValue | null; seen: string[] };

const conf = z.number().min(0).max(1);

const PhotoReading = z.object({ partIds: z.array(z.string()), text: z.string(), photoIds: z.array(z.string()), confidence: conf });
const SpeechReading = z.object({ partIds: z.array(z.string()), text: z.string(), claimIds: z.array(z.string()), confidence: conf });

export const RELATIONS = ["agree", "contradict", "complementary", "single_source", "no_evidence"] as const;
export const SPEECH_CONFLICTS = ["none", "resolved", "unresolved"] as const;

export const ModelItem = z.object({
  itemId: z.string(),
  physical: z.boolean(),
  customerChoice: z.boolean(),
  photo: PhotoReading,
  speech: SpeechReading,
  relation: z.enum(RELATIONS),
  speechConflict: z.enum(SPEECH_CONFLICTS),
  combined: z.object({ partIds: z.array(z.string()), text: z.string() }),
  note: z.string(),
});
export type ModelItem = z.infer<typeof ModelItem>;
export const ItemsOutput = z.object({ items: z.array(ModelItem) });

export const VerifyOutput = z.object({ checks: z.array(z.object({ itemId: z.string(), reason: z.string(), supported: z.boolean() })) });

export const verifyResponseSchema = (itemIds: string[]) =>
  obj({ checks: list(obj({ itemId: ids(itemIds), reason: str, supported: { type: "boolean" } })) });

export const FINDING_KINDS = ["contradiction", "overlooked"] as const;
export const ReviewOutput = z.object({
  findings: z.array(
    z.object({
      kind: z.enum(FINDING_KINDS),
      level: z.enum(["high", "medium", "low"]),
      text: z.string(),
      photoIds: z.array(z.string()),
      claimIds: z.array(z.string()),
      confidence: conf,
    }),
  ),
  intentLinks: z.array(z.object({ intentId: z.string(), partId: z.string() })),
});
export type ReviewOutput = z.infer<typeof ReviewOutput>;

const str = { type: "string" };
const num = { type: "number", minimum: 0, maximum: 1 };
const list = (items: unknown) => ({ type: "array", items });
const obj = (properties: Record<string, unknown>) => ({ type: "object", properties, required: Object.keys(properties) });
/** Gemini rejects empty enums, so fall back to a plain string; code validates ids either way. */
const ids = (values: string[]) => (values.length ? { type: "string", enum: values } : str);

export function itemsResponseSchema(v: { itemIds: string[]; partIds: string[]; photoIds: string[]; claimIds: string[] }) {
  const parts = list(ids(v.partIds));
  return obj({
    items: list(
      obj({
        itemId: ids(v.itemIds),
        physical: { type: "boolean" },
        customerChoice: { type: "boolean" },
        photo: obj({ partIds: parts, text: str, photoIds: list(ids(v.photoIds)), confidence: num }),
        speech: obj({ partIds: parts, text: str, claimIds: list(ids(v.claimIds)), confidence: num }),
        relation: { type: "string", enum: [...RELATIONS] },
        speechConflict: { type: "string", enum: [...SPEECH_CONFLICTS] },
        combined: obj({ partIds: parts, text: str }),
        note: str,
      }),
    ),
  });
}

export function reviewResponseSchema(v: { photoIds: string[]; claimIds: string[]; intentIds: string[]; slotIds: string[] }) {
  return obj({
    findings: list(
      obj({
        kind: { type: "string", enum: [...FINDING_KINDS] },
        level: { type: "string", enum: ["high", "medium", "low"] },
        text: str,
        photoIds: list(ids(v.photoIds)),
        claimIds: list(ids(v.claimIds)),
        confidence: num,
      }),
    ),
    intentLinks: list(obj({ intentId: ids(v.intentIds), partId: ids(v.slotIds) })),
  });
}
