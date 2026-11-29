import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { serve } from "@hono/node-server";
import { loadChecklist, stageModelsFromEnv, vonage, vonageConfigured } from "@svc/core";
import { createApp } from "./app.js";
import { openDb } from "./db.js";
import { ensureAdmin, seedDemo } from "./seed.js";
import { CloudStorage, LocalStorage } from "./storage.js";
import { Visits } from "./visits.js";
import { Worker } from "./worker.js";

process.chdir(resolve(import.meta.dirname, "../../.."));
if (existsSync(".env")) process.loadEnvFile(".env");
const env = process.env;
const onCloudRun = Boolean(env.K_SERVICE);
/** Cookies may only travel over plain HTTP on this computer. */
const isLoopback = ["127.0.0.1", "localhost", "::1"].includes(env.HOST || "127.0.0.1");
if (onCloudRun && (!env.DATABASE_URL || !env.GCS_BUCKET)) throw new Error("Cloud Run needs DATABASE_URL and GCS_BUCKET: its own disk is not kept");

const db = await openDb({ url: env.DATABASE_URL, dataDir: ".data/pg" });
const storage = env.GCS_BUCKET ? new CloudStorage(env.GCS_BUCKET, "/tmp/svc-files") : new LocalStorage(".data/files");
const visits = new Visits(db, storage);
const dirs = { dataDir: env.REONIC_DATA_DIR || "docs/data_reonic_big_hack", fixturesDir: "fixtures" };

const admin = await ensureAdmin(db, {
  email: env.ADMIN_EMAIL || "planner@demo.example", password: env.ADMIN_PASSWORD || undefined,
  passwordFile: ".data/first-login.txt", allowGenerated: !onCloudRun,
});
if (env.SEED_DEMO === "1") await seedDemo(db, visits, admin, dirs);

const models = stageModelsFromEnv();
const worker = new Worker(db, storage, { models, photoConcurrency: Number(env.STAGE1_CONCURRENCY || 8) });
worker.start();

const app = createApp({
  db, storage, visits, models, sms: vonageConfigured() ? vonage : undefined,
  defaultChecklist: async () => {
    const path = join(dirs.dataDir, "checklist.example.en.json");
    return existsSync(path) ? loadChecklist(path) : undefined;
  },
  evalFile: "fixtures/eval-report.json", webDir: "apps/web/dist", secureCookies: onCloudRun || !isLoopback, trustProxy: onCloudRun,
});
const server = serve({ fetch: app.fetch, port: Number(env.PORT || 8787), hostname: onCloudRun ? "0.0.0.0" : env.HOST || "127.0.0.1" }, (i) =>
  console.log(`Site Visit Copilot: http://localhost:${i.port}`),
);

let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    server.close();
    // Cloud Run allows 10 seconds. A job that isn't finished by then is picked up again when its lease runs out.
    const timeout = new Promise((r) => setTimeout(r, 8000));
    void Promise.race([worker.stop(), timeout]).then(() => db.close()).finally(() => process.exit(0));
  });
