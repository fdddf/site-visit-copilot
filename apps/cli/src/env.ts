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

export const CONCURRENCY = Number(process.env.STAGE1_CONCURRENCY || 8);
