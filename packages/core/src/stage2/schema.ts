import { z } from "zod";

/**
 * Stage 2 reads one conversation (or voice note) and returns grounded claims. Every claim cites segment ids
 * the caller assigned; code then checks the quote really appears in those segments.
 */

export const SPEAKER_ROLES = ["consultant", "homeowner", "household_member", "document", "other"] as const;
/** People who can decide for the household. */
export const CUSTOMER_ROLES: readonly string[] = ["homeowner", "household_member"];

export const MIN_ROLE_CONFIDENCE = 0.6;

export const CLAIM_TOPICS = [
  "products_wanted",
  "desired_system_size",
  "timeline",
  "financing_budget",
  "competing_offer",
  "smart_energy_management",
  "dynamic_tariff",
  "grid_fee_reduction_14a",
  "ownership",
  "heritage_listed",
  "property_type",
  "building_details",
  "occupants",
  "electricity_consumption",
  "heating_consumption",
  "heating_system",
  "hot_water_setup",
  "solar_thermal",
  "existing_pv",
  "wallbox_ev",
  "roof",
  "scaffolding",
  "meter_cabinet",
  "meters",
  "main_fuse",
  "heat_pump_indoor_location",
  "heat_pump_outdoor_location",
  "distance_to_neighbours",
  "access_dimensions",
  "wall_penetration",
  "customer_personal_data",
  "other",
] as const;

/**
 * statement: someone states a fact. observation: the consultant checks it on site (measures, looks).
 * wish: what the customer wants. uncertain: hedged ("I think", "maybe"). correction: replaces an earlier claim.
 */
export const CLAIM_KINDS = ["statement", "observation", "wish", "uncertain", "correction"] as const;

/**
 * Where the customer stands on a wish, plan or proposal. confirmed: they said it or clearly agreed. reported: a single
 * speaker passes on what the customer decided. open: proposed, but not clearly accepted. none: not the customer's decision.
 */
export const CUSTOMER_POSITIONS = ["confirmed", "reported", "declined", "open", "none"] as const;
export const ABOUT = ["this_customer", "someone_else"] as const;

const conf = z.number().min(0).max(1);

export const Stage2ModelOutput = z.object({
  speakers: z.array(z.object({ speaker: z.string(), role: z.enum(SPEAKER_ROLES), confidence: conf, reason: z.string() })),
  claims: z.array(
    z.object({
      topic: z.enum(CLAIM_TOPICS),
      kind: z.enum(CLAIM_KINDS),
      text: z.string(),
      segmentIds: z.array(z.string()),
      quote: z.string(),
      relatedItemIds: z.array(z.string()),
      suggestedOption: z.string(),
      about: z.enum(ABOUT),
      customerPosition: z.enum(CUSTOMER_POSITIONS),
      customerSegmentId: z.string(),
      confidence: conf,
    }),
  ),
  photoIntents: z.array(z.object({ subject: z.string(), segmentId: z.string(), retake: z.boolean() })),
  summary: z.string(),
});
export type Stage2ModelOutput = z.infer<typeof Stage2ModelOutput>;

export function stage2ResponseSchema(segmentIds: string[], itemIds: string[]): Record<string, unknown> {
  const str = { type: "string" };
  const num = { type: "number", minimum: 0, maximum: 1 };
  const segId = { type: "string", enum: segmentIds };
  return {
    type: "object",
    properties: {
      speakers: {
        type: "array",
        items: {
          type: "object",
          properties: { speaker: str, role: { type: "string", enum: [...SPEAKER_ROLES] }, confidence: num, reason: str },
          required: ["speaker", "role", "confidence", "reason"],
        },
      },
      claims: {
        type: "array",
        items: {
          type: "object",
          properties: {
            topic: { type: "string", enum: [...CLAIM_TOPICS] },
            kind: { type: "string", enum: [...CLAIM_KINDS] },
            text: str,
            segmentIds: { type: "array", items: segId },
            quote: str,
            relatedItemIds: { type: "array", items: { type: "string", enum: itemIds } },
            suggestedOption: str,
            about: { type: "string", enum: [...ABOUT] },
            customerPosition: { type: "string", enum: [...CUSTOMER_POSITIONS] },
            customerSegmentId: { type: "string", enum: [...segmentIds, "none"] },
            confidence: num,
          },
          required: ["topic", "kind", "text", "segmentIds", "quote", "relatedItemIds", "suggestedOption", "about", "customerPosition", "customerSegmentId", "confidence"],
        },
      },
      photoIntents: {
        type: "array",
        items: {
          type: "object",
          properties: { subject: str, segmentId: segId, retake: { type: "boolean" } },
          required: ["subject", "segmentId", "retake"],
        },
      },
      summary: str,
    },
    required: ["speakers", "claims", "photoIntents", "summary"],
  };
}

export type Claim = Stage2ModelOutput["claims"][number] & {
  claimId: string;
  sourceId: string;
  speaker?: string;
  speakerRole?: (typeof SPEAKER_ROLES)[number];
  timeSeconds?: number;
  /** Checked in code: the customer's own words, or a report by the only speaker of a voice note. */
  customerConfirmed: boolean;
  /** false when the quote could not be found in the cited segments: Stage 3 must not treat it as evidence. */
  grounded: boolean;
};

export type Stage2Result = {
  sourceId: string;
  file: string;
  status: "ok" | "stage_error";
  speakers: Stage2ModelOutput["speakers"];
  claims: Claim[];
  photoIntents: Array<Stage2ModelOutput["photoIntents"][number] & { timeSeconds?: number }>;
  summary: string;
  error?: string;
  meta: { model: string; promptVersion: string; latencyMs: number; cached: boolean; inputTokens?: number; outputTokens?: number; droppedClaims: number };
};
