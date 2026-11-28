import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { serve } from "@hono/node-server";
import { loadChecklist, loadVisit, visitInputs, type StageModels } from "@svc/core";

process.chdir(resolve(import.meta.dirname, "../../.."));
if (existsSync(".env")) process.loadEnvFile(".env");

const { createApp } = await import("./app.js");
const { Runner } = await import("./runner.js");
const { VisitStore } = await import("./store.js");
type Visit = import("./store.js").Visit;

const env = process.env;
const dirs = { dataDir: env.REONIC_DATA_DIR || "docs/data_reonic_big_hack", fixturesDir: "fixtures" };

function models(): StageModels {
  const model = env.STAGE1_MODEL;
  if (!model) throw new Error("STAGE1_MODEL is not set. Run `pnpm models` to list available model ids.");
  const thinkingLevel = env.STAGE1_THINKING || undefined;
  const stage = (n: 2 | 3) => ({ model: env[`STAGE${n}_MODEL`] || model, thinkingLevel: env[`STAGE${n}_THINKING`] || thinkingLevel });
  return { stage1: { model, thinkingLevel }, stage2: stage(2), stage3: stage(3) };
}

async function fromFixture(fixtureId: string): Promise<Visit> {
  const fixture = await loadVisit(fixtureId, dirs);
  const { checklist, photos, sources } = await visitInputs(fixture, dirs);
  return {
    id: fixtureId, fixtureId, title: fixture.title, checklist, locks: {},
    photos: photos.map((p) => ({ ...p, name: basename(p.path) })),
    sources: sources.map((s) => ({ ...s, kind: "transcript" })),
  };
}

const store = new VisitStore(".data/visits.db");
for (const file of (await readdir("fixtures/visits")).filter((f) => f.endsWith(".json")).sort()) {
  const id = basename(file, ".json");
  if (store.get(id)) continue;
  try {
    store.save(await fromFixture(id));
  } catch (err) {
    console.warn(`Demo visit ${id} skipped (is REONIC_DATA_DIR set?):`, err instanceof Error ? err.message : err);
  }
}

const app = createApp({
  store,
  runner: new Runner(store, { models, concurrency: Number(env.STAGE1_CONCURRENCY || 8) }),
  uploadDir: ".data/uploads",
  defaultChecklist: () => loadChecklist(join(dirs.dataDir, "checklist.example.en.json")),
  resetFixture: fromFixture,
  evalFile: "out/eval.json",
  webDir: "apps/web/dist",
  password: env.APP_PASSWORD || undefined,
});
// Loopback only. To use it on a phone, set APP_PASSWORD and put an HTTPS tunnel in front.
serve({ fetch: app.fetch, port: Number(env.PORT || 8787), hostname: "127.0.0.1" }, (i) =>
  console.log(`Site Visit Copilot: http://localhost:${i.port}${env.APP_PASSWORD ? " (password protected)" : ""}`),
);
