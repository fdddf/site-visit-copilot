import { existsSync } from "node:fs";
import { resolve } from "node:path";

/** Run from the repo root and load .env, whichever workspace pnpm started us in. */
export const ROOT = resolve(import.meta.dirname, "../../..");
process.chdir(ROOT);
if (existsSync(".env")) process.loadEnvFile(".env");

export const DATA_DIR = process.env.REONIC_DATA_DIR ?? "docs/data_reonic_big_hack";

export function flag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}
export function opt(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

export const DIRS = { dataDir: DATA_DIR, fixturesDir: "fixtures" };

/** Stage 2 and 3 fall back to the Stage 1 model and thinking level. */
export function stageModels() {
  const base = { model: process.env.STAGE1_MODEL ?? "", thinkingLevel: process.env.STAGE1_THINKING || undefined };
  if (!base.model) throw new Error("STAGE1_MODEL is not set. Run `pnpm models` to list available model ids.");
  const stage = (n: 2 | 3) => ({
    model: process.env[`STAGE${n}_MODEL`] || base.model,
    thinkingLevel: process.env[`STAGE${n}_THINKING`] || base.thinkingLevel,
  });
  return { stage1: base, stage2: stage(2), stage3: stage(3) };
}
export const CONCURRENCY = Number(process.env.STAGE1_CONCURRENCY ?? 8);
