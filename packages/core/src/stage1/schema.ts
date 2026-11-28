import { z } from "zod";

/**
 * Stage 1 looks at exactly one photo per call. Everything it says is tied to that photo by the caller,
 * so the model never picks a photo id. Vocabularies are closed enums so Stage 3 can reason over them in code.
 */

export const PHOTO_CATEGORIES = [
  "roof_overview",
  "roof_tile_closeup",
  "building_exterior",
  "scaffolding_area",
  "meter_cabinet",
  "meter_closeup",
  "service_connection_box",
  "heating_system",
  "hot_water_tank",
  "solar_thermal",
  "existing_pv",
  "heat_pump_outdoor_location",
  "heat_pump_indoor_location",
  "wall_penetration_inside",
  "wall_penetration_outside",
  "document",
  "other",
] as const;

export const QUALITY_ISSUES = [
  "blur",
  "glare_or_reflection",
  "finger_in_frame",
  "too_dark",
  "obstructed_or_closed_cover",
  "too_far_away",
  "cropped_subject",
  "unreadable_label",
] as const;

/** Facts Stage 3 maps onto checklist answers. `value` is free text but should use the hinted vocabulary. */
export const OBSERVATION_KEYS = {
  roof_covering:
    "beaver_tail | flat_tile | hollow_pan_tile | frankfurt_pan_tile | corrugated_fibre_cement | slate | metal | bitumen | other",
  roof_obstacles: "comma list: chimney, skylight, dormer, satellite_dish, vent_pipe, solar_thermal, existing_pv, tree_shading, none",
  roof_condition: "good | worn | damaged",
  scaffolding_access: "clear | restricted | blocked (and why)",
  meter_cabinet_age: "modern | old",
  meter_cabinet_board: "wooden_board | plastic_or_metal",
  fuse_type: "screw_in_fuses | circuit_breakers | mixed",
  free_meter_space: "yes | no",
  meter_count: "integer",
  meter_type: "electromechanical_ferraris | digital_modern_meter | smart_meter",
  meter_reading_readable: "yes | no",
  main_fuse_rating: "e.g. 3x35A, or unknown",
  heating_type: "gas_boiler | oil_boiler | heat_pump | electric_storage | district_heating | wood_pellet | other",
  heating_has_tank: "yes | no",
  hot_water_setup: "hot_water_tank | instantaneous_heater | combi_boiler",
  solar_thermal_present: "yes | no",
  existing_pv_present: "yes | no",
  outdoor_space: "short description of the space for a heat pump outdoor unit",
  distance_to_neighbours: ">50m | 20-50m | 10-20m | 5-10m | <5m",
  wall_material: "brick | concrete | timber | insulated_facade | other",
  indoor_access: "short description, e.g. narrow stairs, low door",
  other: "anything else a planner should know",
} as const;

export const HAZARD_TYPES = [
  "asbestos_suspected",
  "old_meter_cabinet",
  "screw_in_fuses",
  "no_free_meter_space",
  "main_fuse_hidden",
  "roof_damage",
  "shading",
  "tight_outdoor_space",
  "difficult_indoor_access",
  "existing_system",
  "other",
] as const;

const conf = z.number().min(0).max(1);

export const Stage1ModelOutput = z.object({
  category: z.enum(PHOTO_CATEGORIES),
  secondaryCategories: z.array(z.enum(PHOTO_CATEGORIES)),
  caption: z.string(),
  quality: z.object({
    usable: z.boolean(),
    issues: z.array(z.enum(QUALITY_ISSUES)),
    note: z.string(),
  }),
  slotMatches: z.array(z.object({ partId: z.string(), confidence: conf, reason: z.string(), unmet: z.string() })),
  observations: z.array(
    z.object({ key: z.enum(Object.keys(OBSERVATION_KEYS) as [keyof typeof OBSERVATION_KEYS]), value: z.string(), confidence: conf }),
  ),
  hazards: z.array(z.object({ type: z.enum(HAZARD_TYPES), confidence: conf, note: z.string() })),
});
export type Stage1ModelOutput = z.infer<typeof Stage1ModelOutput>;

/** JSON schema sent to Gemini. Built by hand (not from zod) to stay inside the subset Gemini accepts. */
export function stage1ResponseSchema(slotPartIds: string[]): Record<string, unknown> {
  const str = { type: "string" };
  const num = { type: "number", minimum: 0, maximum: 1 };
  return {
    type: "object",
    properties: {
      category: { type: "string", enum: [...PHOTO_CATEGORIES] },
      secondaryCategories: { type: "array", items: { type: "string", enum: [...PHOTO_CATEGORIES] } },
      caption: str,
      quality: {
        type: "object",
        properties: {
          usable: { type: "boolean" },
          issues: { type: "array", items: { type: "string", enum: [...QUALITY_ISSUES] } },
          note: str,
        },
        required: ["usable", "issues", "note"],
      },
      slotMatches: {
        type: "array",
        items: {
          type: "object",
          properties: { partId: { type: "string", enum: slotPartIds }, confidence: num, reason: str, unmet: str },
          required: ["partId", "confidence", "reason", "unmet"],
        },
      },
      observations: {
        type: "array",
        items: {
          type: "object",
          properties: { key: { type: "string", enum: Object.keys(OBSERVATION_KEYS) }, value: str, confidence: num },
          required: ["key", "value", "confidence"],
        },
      },
      hazards: {
        type: "array",
        items: {
          type: "object",
          properties: { type: { type: "string", enum: [...HAZARD_TYPES] }, confidence: num, note: str },
          required: ["type", "confidence", "note"],
        },
      },
    },
    required: ["category", "secondaryCategories", "caption", "quality", "slotMatches", "observations", "hazards"],
  };
}

/** What Stage 1 stores per photo: the model's view plus caller-bound identity and run metadata. */
export type Stage1Result = {
  photoId: string;
  file: string;
  sha256: string;
  status: "ok" | "stage_error";
  output?: Stage1ModelOutput;
  error?: string;
  meta: { model: string; promptVersion: string; latencyMs: number; cached: boolean; inputTokens?: number; outputTokens?: number };
};
